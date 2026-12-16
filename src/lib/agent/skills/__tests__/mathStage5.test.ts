import { describe, expect, it } from "vitest";
import { createMathSkill } from "../math";
import type { Mode, SkillRunInput, SkillResult } from "../../types";

async function runSkill(patch: Partial<SkillRunInput>) {
  const skill = createMathSkill();
  const input: SkillRunInput = {
    skill,
    mode: "do" as Mode,
    message: "solve",
    context: { note: "", canvasText: "", selection: null, boardNames: [] },
    ...patch,
  };
  const result = await skill.run(input);
  return skill.verifier ? await skill.verifier(input, result) : result;
}

async function runOnly(patch: Partial<SkillRunInput>): Promise<{ skill: ReturnType<typeof createMathSkill>; input: SkillRunInput; result: SkillResult }> {
  const skill = createMathSkill();
  const input: SkillRunInput = {
    skill,
    mode: "do" as Mode,
    message: "solve",
    context: { note: "", canvasText: "", selection: null, boardNames: [] },
    ...patch,
  };
  const result = await skill.run(input);
  return { skill, input, result };
}

const ctx = (note: string, inkSteps?: { text: string; confirmed: boolean }[]) => ({
  note,
  canvasText: "",
  selection: null,
  boardNames: [] as string[],
  ...(inkSteps ? { inkSteps } : {}),
});

describe("step flow — do mode destinations", () => {
  it("canvas (default): stacked formulas + boxed answer, VERIFIED", async () => {
    const r = await runSkill({ message: "continue step by step", context: ctx("2x + 4 = 12\n2x = 8") });
    expect(r.badge).toBe("VERIFIED");
    const els = (r.change?.elements ?? []) as Array<Record<string, any>>;
    expect(els.length).toBeGreaterThanOrEqual(3);
    expect(els.some((e) => e.type === "rectangle")).toBe(true); // boxed answer border
    const img = els.find((e) => e.customData?.kind === "formula");
    expect(img?.customData?.latex).toContain("x = 4");
    expect(Object.keys(r.change?.files ?? {})).toHaveLength(1);
    expect(r.message).toContain("x = 4");
  });

  it("note destination: append-only, VERIFIED", async () => {
    const note = "2x + 4 = 12\n2x = 8";
    const r = await runSkill({ message: "continue step by step in the note", context: ctx(note) });
    expect(r.badge).toBe("VERIFIED");
    expect(r.change?.note?.startsWith(note)).toBe(true);
    expect(r.change?.note).toContain("x = 4");
    expect(r.change?.elements).toBeUndefined();
  });

  it("chat destination: no change, steps in message, VERIFIED", async () => {
    const r = await runSkill({ message: "continue step by step in chat", context: ctx("2x + 4 = 12\n2x = 8") });
    expect(r.badge).toBe("VERIFIED");
    expect(r.change).toBeUndefined();
    expect(r.message).toContain("x = 4");
  });

  it("wrong user step: badge stays UNVERIFIED, corrected path shown", async () => {
    const r = await runSkill({
      message: "continue step by step in the note",
      context: ctx("2x + 4 = 12\n2x = 12 + 4"),
    });
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.message).toContain("sign-flip");
    expect(r.change?.note).toContain("2x = 8");
    expect(r.change?.note).toContain("x = 4");
  });
});

describe("step flow — guided modes", () => {
  it("check mode: reports first wrong step, no change", async () => {
    const r = await runSkill({
      mode: "check",
      message: "check my work",
      context: ctx("2x + 4 = 12\n2x = 12 + 4"),
    });
    expect(r.change).toBeUndefined();
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.message).toContain("Step 2");
    expect(r.message).toContain("sign-flip");
  });

  it("check mode: all-valid chain earns VERIFIED", async () => {
    const r = await runSkill({
      mode: "check",
      message: "check my work",
      context: ctx("2x + 4 = 12\n2x = 8\nx = 4"),
    });
    expect(r.badge).toBe("VERIFIED");
    expect(r.message).toContain("check out");
  });

  it("hint mode: next step only, no change", async () => {
    const r = await runSkill({
      mode: "hint",
      message: "hint",
      context: ctx("2x + 4 = 12\n2x = 8"),
    });
    expect(r.change).toBeUndefined();
    expect(r.badge).toBe("VERIFIED");
    expect(r.message).toContain("x = 4");
  });

  it("explain mode: explains the wrong step with counterexample", async () => {
    const r = await runSkill({
      mode: "explain",
      message: "explain",
      context: ctx("2x + 4 = 12\n2x = 12 + 4"),
    });
    expect(r.change).toBeUndefined();
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.message).toContain("does not follow");
    expect(r.message).toContain("2x = 8");
  });

  it("practice mode: problems + answer appendix, verifier keeps VERIFIED", async () => {
    const r = await runSkill({
      mode: "practice",
      message: "give me practice",
      context: ctx("2x + 4 = 12"),
    });
    expect(r.badge).toBe("VERIFIED");
    expect(r.change?.note).toContain("Practice problems:");
    expect(r.change?.note).toContain("Answer key");
    expect(r.change?.note).toContain("x = 5");
  });
});

describe("handwriting gate (Stage 3 confirm-first)", () => {
  it("unconfirmed ink math is NOT solved", async () => {
    const r = await runSkill({
      message: "solve",
      context: ctx("", [{ text: "2x + 4 = 12", confirmed: false }]),
    });
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.change).toBeUndefined();
    expect(r.message).toContain("isn't confirmed");
  });

  it("confirmed ink chain is solved from the ink (note destination)", async () => {
    const r = await runSkill({
      message: "continue step by step in the note",
      context: ctx("", [{ text: "2x + 4 = 12\n2x = 8", confirmed: true }]),
    });
    expect(r.badge).toBe("VERIFIED");
    expect(r.change?.note).toContain("2x + 4 = 12");
    expect(r.change?.note).toContain("x = 4");
  });
});

describe("self-consistency (gated by wording, VERIFIED-only majority)", () => {
  it("double-check: 2/3 drafts verify, majority reported", async () => {
    const drafts = ["2x = 8\nx = 4", "x = 4", "x = 5"];
    let i = 0;
    const r = await runSkill({
      message: "solve this and double-check",
      llm: async () => drafts[Math.min(i++, drafts.length - 1)],
      context: ctx("2x + 4 = 12"),
    });
    expect(r.badge).toBe("VERIFIED");
    const evidence = r.badgeEvidence.join(" ");
    expect(evidence).toContain("Self-consistency: 2/3");
    expect(evidence).toContain("Majority among verified drafts: x = 4");
  });
});

describe("false-VERIFIED hunt (verifier must never upgrade wrong work)", () => {
  it("step-flow: claimed VERIFIED on a wrong chain is downgraded", async () => {
    const skill = createMathSkill();
    const input: SkillRunInput = {
      skill,
      mode: "do",
      message: "continue step by step",
      context: ctx("2x + 4 = 12\n2x = 12 + 4"),
    };
    const fake: SkillResult = {
      change: { label: "t", note: "2x + 4 = 12\n2x = 12 + 4\nx = 8", summary: "s" },
      message: "s",
      badge: "VERIFIED",
      badgeEvidence: ["claimed"],
      repairs: 0,
      extra: { stepFlow: true, stepFlowMode: "do" },
    };
    const out = skill.verifier ? await skill.verifier(input, fake) : fake;
    expect(out.badge).toBe("UNVERIFIED");
    expect(out.badgeEvidence.join(" ")).toContain("Independent re-check failed");
  });

  it("legacy verify task: wrong value claimed VERIFIED is downgraded", async () => {
    const skill = createMathSkill();
    const input: SkillRunInput = {
      skill,
      mode: "do",
      message: "check",
      context: ctx("2x + 4 = 12"),
    };
    const fake: SkillResult = {
      change: { label: "t", note: "2x + 4 = 12\nCheck: x = 5 ✓", summary: "s" },
      message: "s",
      badge: "VERIFIED",
      badgeEvidence: ["claimed"],
      repairs: 0,
      extra: { task: { kind: "verify", equation: "2x + 4 = 12", variable: "x", value: 5 } },
    };
    const out = skill.verifier ? await skill.verifier(input, fake) : fake;
    expect(out.badge).toBe("UNVERIFIED");
  });

  it("end-to-end: wrong draft answer through run+verifier never VERIFIED", async () => {
    const { result } = await runOnly({
      message: "continue step by step in the note",
      context: ctx("2x + 4 = 12\nx = 5"),
    });
    expect(result.badge).not.toBe("VERIFIED");
    expect(result.badge).toBe("UNVERIFIED");
  });
});
