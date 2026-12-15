import { describe, expect, it } from "vitest";
import { createMathSkill, renderLatex } from "../math";
import type { SkillRunInput } from "../../types";

const base = {
  skill: createMathSkill(),
  mode: "do" as const,
  context: { note: "2x + 4 = 12", canvasText: "", selection: null, boardNames: [] },
};

async function runSkill(patch: Partial<SkillRunInput>) {
  const skill = createMathSkill();
  const input: SkillRunInput = {
    skill,
    mode: "do",
    message: "solve the rest",
    context: base.context,
    ...patch,
  };
  const result = await skill.run(input);
  return skill.verifier ? await skill.verifier(input, result) : result;
}

describe("math skill — solve", () => {
  it("solves 2x + 4 = 12 → x = 4", async () => {
    const r = await runSkill({ message: "solve the rest" });
    expect(r.change?.note).toContain("x = 4");
    expect(r.badge).toBe("VERIFIED");
    expect(r.badgeEvidence[0]).toContain("VERIFIED");
  });

  it("solves 3x = 9 → x = 3", async () => {
    const r = await runSkill({
      message: "solve",
      context: { note: "3x = 9", canvasText: "", selection: null, boardNames: [] },
    });
    expect(r.change?.note).toContain("x = 3");
    expect(r.badge).toBe("VERIFIED");
  });
});

describe("math skill — evaluate", () => {
  it("evaluates expression with real arithmetic", async () => {
    const r = await runSkill({
      message: "calculate 2+3",
      context: { note: "", canvasText: "", selection: null, boardNames: [] },
    });
    expect(r.change?.note).toContain("= 5");
    expect(r.badge).toBe("VERIFIED");
  });
});

describe("math skill — equivalence", () => {
  // equivalence detection lives in detectMath only for solve/evaluate;
  // verifier-side check_equivalence is exercised through the skill API by
  // constructing a task directly. Here we check the run path handles
  // non-equation input gracefully (no crash, honest badge).
  it("does not crash on non-math input", async () => {
    const r = await runSkill({
      message: "hello",
      context: { note: "just a story", canvasText: "", selection: null, boardNames: [] },
    });
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.badgeEvidence.join(" ")).toContain("No math");
  });
});

describe("math skill — units", () => {
  it("converts 5 km to m = 5000 m", async () => {
    const r = await runSkill({
      message: "convert 5 km to m",
      context: { note: "", canvasText: "", selection: null, boardNames: [] },
    });
    expect(r.change?.note).toContain("5000");
    expect(r.badge).toBe("VERIFIED");
  });
});

describe("math skill — verifier (substitution)", () => {
  it("marks a wrong proposed solution UNVERIFIED", async () => {
    const skill = createMathSkill();
    const input: SkillRunInput = {
      skill, mode: "do", message: "check",
      context: { note: "2x + 4 = 12", canvasText: "", selection: null, boardNames: [] },
    };
    // Pretend the model proposed x = 5 (wrong) with a solve task.
    const fakeResult = {
      change: { label: "t", note: "2x + 4 = 12\n\\(x = 5\\)", summary: "s" },
      message: "s",
      badge: "VERIFIED" as const,
      badgeEvidence: ["claimed"],
      repairs: 0,
      extra: { task: { kind: "solve", equation: "2x+4 = 12", variable: "x" } },
    };
    const out = skill.verifier ? await skill.verifier(input, fakeResult as any) : fakeResult;
    expect(out.badge).toBe("UNVERIFIED");
  });
});

describe("renderLatex", () => {
  it("renders valid LaTeX to HTML", () => {
    const html = renderLatex("x^2 + 1");
    expect(html).toContain("katex");
  });
  it("gracefully handles invalid LaTeX (throwOnError=false)", () => {
    const html = renderLatex("\\nope{");
    expect(typeof html).toBe("string");
    expect(html.length).toBeGreaterThan(0);
  });
});
