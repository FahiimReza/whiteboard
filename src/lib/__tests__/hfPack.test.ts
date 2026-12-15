import { describe, expect, it } from "vitest";
import { classifyHfFiles, incompatibleReasonFor, packConsentText, quantFromName } from "../hfPack";
import type { HfFile } from "../api";

// Mirrors prism-ml/Ternary-Bonsai-2.5-27B-GGUF (names + sizes via the HF
// blobs API, 2026-12-15) plus its non-model siblings.
const BONSAI_25_FILES: HfFile[] = [
  { name: "Ternary-Bonsai-2.5-27B-PQ2_0-mtp.gguf", size: 7_100_000_000 },
  { name: "Ternary-Bonsai-2.5-27B-PQ2_0.gguf", size: 7_253_354_848, sha256: "103a11c9" },
  { name: "Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf", size: 7_200_000_000 },
  { name: "Ternary-Bonsai-2.5-27B-PTQ1_0.gguf", size: 7_300_000_000 },
  { name: "Ternary-Bonsai-2.5-27B-Q2_0-mtp.gguf", size: 7_800_000_000 },
  { name: "Ternary-Bonsai-2.5-27B-Q2_0.gguf", size: 7_673_194_848, sha256: "84496171ca79d4d33fb45612a2afd8303ec494baf916281023b7dc9cb3b3b9fa" },
  { name: "Ternary-Bonsai-2.5-27B-mmproj-BF16.gguf", size: 931_145_856 },
  { name: "Ternary-Bonsai-2.5-27B-mmproj-Q8_0.gguf", size: 629_246_976, sha256: "6807ede6" },
  { name: "README.md", size: 12_000 },
  { name: "presets/llama.cpp/mtp-cuda.json", size: 2_000 },
];

describe("classifyHfFiles (Bonsai 2.5 repo fixture)", () => {
  it("recommends stock Q2_0 and flags PTQ/PQ/MTP incompatible", () => {
    const { models } = classifyHfFiles(BONSAI_25_FILES);
    const rec = models.filter((m) => m.recommended);
    expect(rec).toHaveLength(1);
    expect(rec[0].name).toContain("-Q2_0.gguf");
    expect(rec[0].name).not.toContain("-mtp");

    const byName = new Map(models.map((m) => [m.name, m]));
    expect(byName.get("Ternary-Bonsai-2.5-27B-PTQ1_0.gguf")?.incompatibleReason).toContain("PTQ/PQ");
    expect(byName.get("Ternary-Bonsai-2.5-27B-PQ2_0.gguf")?.incompatibleReason).toContain("PTQ/PQ");
    expect(byName.get("Ternary-Bonsai-2.5-27B-Q2_0-mtp.gguf")?.incompatibleReason).toContain("MTP");
    expect(byName.get("Ternary-Bonsai-2.5-27B-Q2_0.gguf")?.incompatibleReason).toBeNull();
  });

  it("recommends mmproj-Q8_0 over BF16", () => {
    const { mmprojs } = classifyHfFiles(BONSAI_25_FILES);
    const rec = mmprojs.filter((m) => m.recommended);
    expect(rec).toHaveLength(1);
    expect(rec[0].name).toContain("mmproj-Q8_0");
  });

  it("puts non-GGUF files in others", () => {
    const { others } = classifyHfFiles(BONSAI_25_FILES);
    expect(others.map((o) => o.name)).toContain("README.md");
    expect(others.map((o) => o.name)).toContain("presets/llama.cpp/mtp-cuda.json");
  });
});

describe("quantFromName / incompatibleReasonFor", () => {
  it("extracts quants", () => {
    expect(quantFromName("model-Q4_K_M.gguf")).toBe("Q4_K_M");
    expect(quantFromName("mmproj-Q8_0.gguf")).toBe("Q8_0");
    expect(quantFromName("model-PTQ1_0.gguf")).toBe("PTQ1_0");
    expect(quantFromName("README.md")).toBeNull();
  });

  it("flags reasons", () => {
    expect(incompatibleReasonFor("x-Q2_0-mtp.gguf")).toContain("MTP");
    expect(incompatibleReasonFor("x-PQ2_0.gguf")).toContain("Fork-only");
    expect(incompatibleReasonFor("x-Q2_0.gguf")).toBeNull();
  });
});

describe("packConsentText", () => {
  it("includes repo, total size, license, gated warning", () => {
    const { models } = classifyHfFiles(BONSAI_25_FILES);
    const pick = models.filter((m) => m.recommended);
    const text = packConsentText("prism-ml/Ternary-Bonsai-2.5-27B-GGUF", "apache-2.0", true, pick);
    expect(text).toContain("prism-ml/Ternary-Bonsai-2.5-27B-GGUF");
    expect(text).toContain("7.67 GB");
    expect(text).toContain("apache-2.0");
    expect(text).toContain("gated");
  });
});
