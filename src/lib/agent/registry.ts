/**
 * Skill registry: loads built-in skills plus user-defined custom skills.
 * Custom skills are persisted in localStorage (`wb_skills`) and included in
 * backup/export (see lib/backup.ts `skills` field). They may only declare
 * read/propose tools — never compute/sandbox/network.
 */

import type { CustomSkill, Skill, SkillRegistry } from "./types";

const CUSTOM_KEY = "wb_skills";

/** Timestamp helper so tests stay deterministic. */
export function nowISO(): string {
  return new Date().toISOString();
}

export function createRegistry(builtIn: Skill[]): SkillRegistry {
  const byId = new Map<string, Skill>();
  for (const s of builtIn) byId.set(s.id, s);

  const custom = loadCustom();

  function save(): void {
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify([...custom.values()]));
    } catch {
      // localStorage may be unavailable/quota-exceeded in some test envs.
    }
  }

  function loadCustom(): Map<string, CustomSkill> {
    const m = new Map<string, CustomSkill>();
    try {
      const raw = localStorage.getItem(CUSTOM_KEY);
      if (!raw) return m;
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return m;
      for (const item of arr) {
        if (item && typeof item === "object" && item.id && item.name) {
          m.set(String(item.id), item as CustomSkill);
        }
      }
    } catch {
      // corrupt localStorage entry → start fresh rather than crash.
    }
    return m;
  }

  function asSkill(c: CustomSkill): Skill {
    return {
      id: c.id,
      name: c.name,
      description: c.description,
      detect: { keywords: [], patterns: [], requiresContent: false },
      systemGuidance: c.instructions,
      tools: ["read-note", "read-canvas", "read-selection", "read-boards", "propose-change", "ask-user"],
      modes: ["do", "hint", "check", "explain", "outline"],
      verifier: undefined,
      examples: c.examples,
      run: async () => ({
        change: undefined,
        message: `Custom skill "${c.name}" has no executable implementation — it is instructions for you (the model) to follow.`,
        badge: "UNVERIFIED",
        badgeEvidence: ["Model judgment only — custom skills are prompt-based, not tool-verified."],
        repairs: 0,
      }),
    };
  }

  return {
    builtIn: byId,
    custom,
    get(id: string): Skill | CustomSkill | undefined {
      return byId.get(id) ?? custom.get(id);
    },
    all(): (Skill | CustomSkill)[] {
      return [...byId.values(), ...custom.values()];
    },
    enabled(): (Skill | CustomSkill)[] {
      return this.all().filter((s) => "enabled" in s ? (s as CustomSkill).enabled : true);
    },
    addCustom(s: CustomSkill): void {
      const now = nowISO();
      custom.set(s.id, { ...s, createdAt: s.createdAt || now, updatedAt: now });
      save();
    },
    updateCustom(id: string, patch: Partial<CustomSkill>): void {
      const cur = custom.get(id);
      if (!cur) throw new Error(`Unknown custom skill "${id}".`);
      custom.set(id, { ...cur, ...patch, updatedAt: nowISO() });
      save();
    },
    removeCustom(id: string): void {
      custom.delete(id);
      save();
    },
    asSkill,
  };
}
