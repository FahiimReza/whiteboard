import { beforeEach, describe, expect, it } from "vitest";
import { createRegistry } from "../registry";
import { createOrchestrator, echoGuard } from "../orchestrator";
import { createMathSkill } from "../skills/math";
import { createWritingSkill } from "../skills/writing";
import type { CustomSkill, SkillRunInput } from "../types";

function ctx() {
  return { note: "2x + 4 = 12", canvasText: "", selection: null, boardNames: ["Board 1"] };
}

beforeEach(() => {
  // @ts-expect-error test shim for node env
  globalThis.localStorage ??= {
    _d: new Map(),
    getItem(k: string) { return this._d.has(k) ? this._d.get(k) : null; },
    setItem(k: string, v: string) { this._d.set(k, v); },
    removeItem(k: string) { this._d.delete(k); },
  };
  (globalThis.localStorage as any)._d.clear();
});

describe("registry — custom skills", () => {
  it("adds, updates, disables, removes custom skills and persists to localStorage", () => {
    const reg = createRegistry([createMathSkill()]);
    const cs: CustomSkill = {
      id: "mine", name: "Mine", description: "d", instructions: "do thing",
      examples: ["e"], createdAt: "", updatedAt: "", enabled: true,
    };
    reg.addCustom(cs);
    expect(reg.get("mine")).toBeTruthy();
    expect(localStorage.getItem("wb_skills")).toContain("mine");
    reg.updateCustom("mine", { enabled: false });
    const enabled = reg.enabled().map((s) => s.id);
    expect(enabled).not.toContain("mine");
    expect(enabled).toContain("math");
    reg.removeCustom("mine");
    expect(reg.get("mine")).toBeUndefined();
  });

  it("built-in skills are always present", () => {
    const reg = createRegistry([createMathSkill(), createWritingSkill()]);
    expect(reg.enabled().map((s) => s.id)).toEqual(expect.arrayContaining(["math", "writing"]));
  });

  it("asSkill converts custom skill with read/propose tools only", () => {
    const reg = createRegistry([]);
    const s = reg.asSkill({
      id: "x", name: "X", description: "d", instructions: "i", examples: [],
      createdAt: "", updatedAt: "", enabled: true,
    });
    expect(s.tools).not.toContain("sandbox");
    expect(s.tools).not.toContain("compute");
  });
});

describe("orchestrator echo guard", () => {
  it("strips no-op note changes to UNVERIFIED", () => {
    const skill = createWritingSkill();
    const inp: SkillRunInput = {
      skill, mode: "do", message: "tighten",
      context: { note: "same text", canvasText: "", selection: null, boardNames: [] },
    };
    const result = {
      change: { label: "t", note: "same text", summary: "s" },
      message: "s", badge: "VERIFIED" as const, badgeEvidence: ["e"], repairs: 0,
    };
    const guarded = echoGuard(inp, result as any);
    expect(guarded.badge).toBe("UNVERIFIED");
    expect(guarded.change?.note).toBeUndefined();
  });

  it("keeps real changes", () => {
    const skill = createWritingSkill();
    const inp: SkillRunInput = {
      skill, mode: "do", message: "x",
      context: { note: "a", canvasText: "", selection: null, boardNames: [] },
    };
    const result = {
      change: { label: "t", note: "completely different longer note here", summary: "s" },
      message: "s", badge: "VERIFIED" as const, badgeEvidence: ["e"], repairs: 0,
    };
    const guarded = echoGuard(inp, result as any);
    expect(guarded.badge).toBe("VERIFIED");
    expect(guarded.change?.note).toBeDefined();
  });

  it("unknown skill returns honest UNVERIFIED", async () => {
    const reg = createRegistry([createMathSkill()]);
    const orch = createOrchestrator(reg);
    const fake = { id: "nope", name: "Nope", description: "", detect: {}, systemGuidance: "", tools: [], modes: [], run: async () => ({ badge: "UNVERIFIED", badgeEvidence: [], repairs: 0 }) } as any;
    const r = await orch.run({ skill: fake, mode: "do", message: "hi", context: ctx() }, { boardId: 1 });
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.message).toContain("Unknown skill");
  });
});

// FakeLLM-based routing is covered in router.test.ts.
