/**
 * Custom skills: markdown files with YAML front-matter (Stage 1).
 *
 * Format:
 *   ---
 *   name: My Skill
 *   description: What it does
 *   instructions: |
 *     System prompt guidance for the skill.
 *   examples:
 *     - example one
 *     - example two
 *   ---
 *   # Optional markdown body (appended to instructions)
 *
 * Custom skills can only use read/propose tools — enforced by stripping any
 * declared tools and by the registry (see registry.ts `asSkill`). They are
 * stored in localStorage and included in backup/export.
 */

import type { CustomSkill } from "./types";

export function parseFrontMatter(markdown: string): { meta: Record<string, string>; body: string } {
  const m = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\s*\r?\n?([\s\S]*)$/);
  if (!m) throw new Error("No front-matter block found. Expected a file starting with ---.");
  const [, yaml, body] = m;
  const meta: Record<string, string> = {};
  const lines = yaml.split("\n");
  let currentKey: string | null = null;
  let currentIndent = 0;
  let isList = false;

  function flush() {
    if (currentKey) meta[currentKey] = meta[currentKey] ?? "";
    currentKey = null;
    isList = false;
  }

  for (const rawLine of lines) {
    if (/^\s*$/.test(rawLine)) continue;
    const kv = rawLine.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv && !/^\s/.test(rawLine)) {
      // flush previous value (already in meta)
      const [, k, rest] = kv;
      const v = rest.trim();
      currentKey = k;
      currentIndent = 0;
      isList = false;
      if (v === "|" || v === ">" || v === "") {
        meta[k] = "";
      } else {
        meta[k] = unquote(v);
      }
      continue;
    }
    if (currentKey) {
      const indent = rawLine.length - rawLine.replace(/^\s+/, "").length;
      if (currentIndent === 0) currentIndent = indent;
      const trimmed = rawLine.trim();
      const prev = meta[currentKey] ?? "";
      if (trimmed.startsWith("- ") || trimmed === "-") {
        isList = true;
        const item = trimmed.replace(/^-\s*/, "");
        meta[currentKey] = prev ? `${prev}\n${item}` : item;
      } else {
        meta[currentKey] = prev ? `${prev}\n${trimmed}` : trimmed;
      }
      void isList;
    }
  }
  flush();
  return { meta, body: body.trim() };
}

function unquote(s: string): string {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

export function slugify(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s || "skill";
}

/** Parse a custom-skill markdown file into a CustomSkill. Throws on missing fields. */
export function parseCustomSkill(markdown: string, defaultId?: string): CustomSkill {
  const { meta, body } = parseFrontMatter(markdown);
  const name = meta.name?.trim();
  if (!name) throw new Error("Custom skill is missing required front-matter field: name.");
  const description = (meta.description ?? "").trim() || name;
  let instructions = (meta.instructions ?? "").trim();
  if (body) instructions = instructions ? `${instructions}\n\n${body}` : body;
  if (!instructions) throw new Error("Custom skill is missing required front-matter field: instructions.");
  const examples = (meta.examples ?? "")
    .split("\n")
    .map((e) => e.trim())
    .filter(Boolean)
    .slice(0, 20);
  const id = (meta.id ?? "").trim() || defaultId || slugify(name);
  return {
    id,
    name,
    description,
    instructions,
    examples,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    enabled: meta.enabled === undefined ? true : meta.enabled !== "false",
  };
}

/** Serialize a CustomSkill back to a markdown file (for export/edit). */
export function serializeCustomSkill(s: CustomSkill): string {
  const esc = (v: string) => (/\n|:/.test(v) ? `|\n  ${v.split("\n").join("\n  ")}` : v);
  let out = `---\nid: ${s.id}\nname: ${s.name}\ndescription: ${esc(s.description)}\n`;
  out += `enabled: ${s.enabled}\ninstructions: |\n`;
  out += s.instructions.split("\n").map((l) => `  ${l}`).join("\n") + "\n";
  if (s.examples.length) {
    out += `examples:\n${s.examples.map((e) => `  - ${e}`).join("\n")}\n`;
  }
  out += "---\n";
  return out;
}

/* ------------------------------------------------------------------ */
/* Local persistence (shared with the registry + backup)              */
/* ------------------------------------------------------------------ */

const STORAGE_KEY = "wb_skills";

export function loadStoredSkills(): CustomSkill[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as CustomSkill[]) : [];
  } catch {
    return [];
  }
}

export function storeSkills(list: CustomSkill[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // silent — localStorage may be unavailable in some contexts
  }
}

/** Merge imported skills (by id; imported wins) into local storage. */
export function mergeStoredSkills(incoming: CustomSkill[]): CustomSkill[] {
  const existing = new Map(loadStoredSkills().map((s) => [s.id, s]));
  for (const s of incoming) existing.set(s.id, s);
  const merged = [...existing.values()];
  storeSkills(merged);
  return merged;
}
