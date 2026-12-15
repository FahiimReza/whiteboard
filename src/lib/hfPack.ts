/**
 * Pure Hugging Face pack classification (Stage 1): group a repo's files
 * into downloadable model / mmproj candidates, flag files the bundled
 * llama.cpp cannot load (fork-only PTQ/PQ quants, MTP draft variants),
 * and pick sensible defaults. Unit-tested against a fixture mirroring the
 * real prism-ml/Ternary-Bonsai-2.5-27B-GGUF repo listing.
 */
import type { HfFile } from "./api";

export type FileKind = "model" | "mmproj" | "other";

export interface ClassifiedFile {
  name: string;
  size: number;
  sha256: string | null;
  kind: FileKind;
  quant: string | null;
  incompatibleReason: string | null;
  recommended: boolean;
}

export interface ClassifiedRepo {
  models: ClassifiedFile[];
  mmprojs: ClassifiedFile[];
  others: ClassifiedFile[];
}

const QUANT_RE = /(PTQ\d_\d|PQ\d_\d|Q2_K|Q3_K|Q4_K_M|Q4_K_S|Q4_0|Q4_1|Q5_K_M|Q5_K_S|Q5_0|Q5_1|Q6_K|Q8_0|Q8_K|Q2_0|IQ4_XS|IQ3_M|IQ3_S|IQ2_M|IQ2_S|IQ1_M|IQ1_S|BF16|F16|F32)/i;

export function quantFromName(name: string): string | null {
  const m = QUANT_RE.exec(name);
  return m ? m[1].toUpperCase() : null;
}

export function incompatibleReasonFor(name: string): string | null {
  if (/-mtp(\.|-|$)/i.test(name) || /mtp/i.test(name)) {
    return "MTP draft variant — the bundled engine cannot load it. Pick the non-MTP file.";
  }
  if (/PTQ\d/i.test(name) || /PQ\d/i.test(name)) {
    return "Fork-only quantization (PTQ/PQ) — the bundled engine cannot load it. Pick a stock quantization (Q2_0, Q4_K_M, Q8_0…).";
  }
  return null;
}

/** Stock quants the bundled llama.cpp loads, best first for large models. */
const MODEL_QUANT_RANK: Record<string, number> = {
  Q2_0: 0,
  Q4_K_M: 1,
  Q5_K_M: 2,
  Q6_K: 3,
  Q8_0: 4,
  Q4_K_S: 5,
  Q5_K_S: 6,
  Q4_0: 7,
  Q4_1: 8,
  Q5_0: 9,
  Q5_1: 10,
  Q8_K: 11,
  Q3_K: 12,
  Q2_K: 13,
};

export function classifyHfFiles(files: HfFile[]): ClassifiedRepo {
  const models: ClassifiedFile[] = [];
  const mmprojs: ClassifiedFile[] = [];
  const others: ClassifiedFile[] = [];
  for (const f of files) {
    const lower = f.name.toLowerCase();
    const base: ClassifiedFile = {
      name: f.name,
      size: f.size,
      sha256: f.sha256 ?? null,
      kind: "other",
      quant: quantFromName(f.name),
      incompatibleReason: incompatibleReasonFor(f.name),
      recommended: false,
    };
    if (!lower.endsWith(".gguf")) {
      others.push(base);
    } else if (lower.includes("mmproj")) {
      base.kind = "mmproj";
      mmprojs.push(base);
    } else {
      base.kind = "model";
      models.push(base);
    }
  }
  // Recommended model: best stock quant rank among compatible files
  // (ties broken by larger size — more of the model at that quant).
  const compatible = models.filter((m) => !m.incompatibleReason);
  compatible.sort((a, b) => {
    const ra = MODEL_QUANT_RANK[a.quant ?? ""] ?? 99;
    const rb = MODEL_QUANT_RANK[b.quant ?? ""] ?? 99;
    return ra - rb || b.size - a.size;
  });
  if (compatible[0]) compatible[0].recommended = true;
  // Recommended mmproj: Q8_0 first, then BF16, then largest.
  const mmRank = (q: string | null) => (q === "Q8_0" ? 0 : q === "BF16" ? 1 : 2);
  const mmSorted = [...mmprojs].sort((a, b) => mmRank(a.quant) - mmRank(b.quant) || b.size - a.size);
  if (mmSorted[0]) mmSorted[0].recommended = true;
  return { models, mmprojs, others };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}

/** Consent-dialog text shown before any download starts. */
export function packConsentText(repo: string, license: string | null | undefined, gated: boolean, files: ClassifiedFile[]): string {
  const total = files.reduce((s, f) => s + f.size, 0);
  const lines = [
    `Download from Hugging Face repository ${repo}?`,
    `Files: ${files.map((f) => `${f.name} (${formatBytes(f.size)})`).join(", ")}`,
    `Total size: ${formatBytes(total)} (plus free-space headroom).`,
    `License: ${license ?? "not stated in repo metadata — check the repo page"}.`,
  ];
  if (gated) lines.push("This repository is gated: you must accept its license on Hugging Face first (a token may be required).");
  lines.push("Downloads happen in the app (Rust), are SHA-256 verified when the repo publishes hashes, and can be cancelled/resumed.");
  return lines.join("\n");
}
