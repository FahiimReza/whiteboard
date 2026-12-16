import { describe, expect, it } from "vitest";
import {
  checkEquationChain,
  continueSolution,
  detectVariableInEquation,
  extractFinalAnswer,
  generateEngineSteps,
  parseEquationChain,
  selfConsistency,
  verifyDraftSolution,
} from "../copilot/solver";

const chain = (text: string) => parseEquationChain(text, "note");

describe("parseEquationChain / detectVariable", () => {
  it("parses note chains, numbered steps, labels, semicolons, ink source", () => {
    expect(chain("2x + 4 = 12\n2x = 8\nx = 4").map((s) => s.raw)).toEqual(["2x + 4 = 12", "2x = 8", "x = 4"]);
    expect(chain("1) 2x = 8\n2. x = 4")).toHaveLength(2);
    expect(chain("Answer: x = 4")[0].raw).toBe("x = 4");
    expect(chain("2x = 8; x = 4")).toHaveLength(2);
    expect(parseEquationChain("2x = 8\nx = 4", "ink").every((s) => s.source === "ink")).toBe(true);
    expect(chain("no equations here")).toHaveLength(0);
    expect(chain("\\(2x + 4 = 12\\)")[0].lhs).toBe("2x + 4");
  });
  it("detects the unknown, ignoring function names", () => {
    expect(detectVariableInEquation("2y + 3 = 7")).toBe("y");
    expect(detectVariableInEquation("sin(x) + 1 = 2")).toBe("x");
    expect(detectVariableInEquation("2t^2 - 8 = 0")).toBe("t");
  });
  it("extracts final answers incl. fractions", () => {
    expect(extractFinalAnswer("2x = 8\nx = 4", "x")).toBe(4);
    expect(extractFinalAnswer("x = 9/2", "x")).toBeCloseTo(4.5, 12);
    expect(extractFinalAnswer("no answer here", "x")).toBeNull();
  });
});

describe("step-checker fixtures (exact first-wrong index)", () => {
  it("correct chain: no wrong step, stop at end", async () => {
    const r = await checkEquationChain(chain("2x + 4 = 12\n2x = 8\nx = 4"), "x");
    expect(r.firstWrongIndex).toBeNull();
    expect(r.stopIndex).toBe(2);
  });
  it("scaling both sides is a valid step", async () => {
    const r = await checkEquationChain(chain("2x = 8\n6x = 24\nx = 4"), "x");
    expect(r.firstWrongIndex).toBeNull();
  });
  it("sign-flip chain: first wrong at index 1, classified, counterexample given", async () => {
    const r = await checkEquationChain(chain("2x + 4 = 12\n2x = 12 + 4\nx = 8"), "x");
    expect(r.firstWrongIndex).toBe(1);
    expect(r.stopIndex).toBe(0);
    const bad = r.stepChecks[0];
    expect(bad.valid).toBe(false);
    expect(bad.mistake).toBe("sign-flip");
    expect(bad.counterexample).toBeDefined();
    expect(bad.counterexample?.variable).toBe("x");
    // The counterexample value must really separate the two residuals.
    const ce = bad.counterexample!;
    expect(Math.abs((ce.prevResidual ?? 0) - (ce.residual ?? 0))).toBeGreaterThan(1e-6);
  });
  it("arithmetic-slip chain: classified arithmetic", async () => {
    const r = await checkEquationChain(chain("2x = 12 - 4\n2x = 7"), "x");
    expect(r.firstWrongIndex).toBe(1);
    expect(r.stepChecks[0].mistake).toBe("arithmetic");
  });
  it("distribution chain: classified distribution", async () => {
    const r = await checkEquationChain(chain("2*(x + 3) = 10\n2x + 3 = 10"), "x");
    expect(r.firstWrongIndex).toBe(1);
    expect(r.stepChecks[0].mistake).toBe("distribution");
    expect(r.stepChecks[0].explanation).toContain("2x + 6");
  });
  it("dropped-term chain: classified dropped-term", async () => {
    const r = await checkEquationChain(chain("x^2 + 2x = 5\nx^2 = 5"), "x");
    expect(r.firstWrongIndex).toBe(1);
    expect(r.stepChecks[0].mistake).toBe("dropped-term");
  });
  it("wrong answer at the end is caught even when algebra form looks isolated", async () => {
    const r = await checkEquationChain(chain("2x + 4 = 12\n2x = 8\nx = 5"), "x");
    expect(r.firstWrongIndex).toBe(2);
  });
});

describe("canonical engine steps + continuation", () => {
  it("linear: collect + isolate, finalVerified by substitution", async () => {
    const r = await generateEngineSteps("2x + 4 = 12", "x");
    const plains = r.steps.map((s) => s.plain);
    expect(plains).toContain("2x = 8");
    expect(plains).toContain("x = 4");
    expect(r.finalVerified).toBe(true);
  });
  it("brackets: expand step comes first", async () => {
    const r = await generateEngineSteps("2*(x + 3) = 10", "x");
    expect(r.steps[0].plain).toBe("2x + 6 = 10");
    expect(r.finalVerified).toBe(true);
  });
  it("quadratic no-real-roots: verified claim with explanation step", async () => {
    const r = await generateEngineSteps("x^2 + 1 = 0", "x");
    expect(r.solution.kind).toBe("no-real-roots");
    expect(r.finalVerified).toBe(true);
    expect(r.steps.map((s) => s.plain)).toContain("no real solutions");
  });
  it("continueSolution: next step after a valid partial chain", async () => {
    const flow = await continueSolution(chain("2x + 4 = 12\n2x = 8"));
    expect(flow.check.firstWrongIndex).toBeNull();
    expect(flow.nextStep?.plain).toBe("x = 4");
  });
  it("continueSolution: wrong user step flagged, correct continuation next", async () => {
    const flow = await continueSolution(chain("2x + 4 = 12\n2x = 12 + 4"));
    expect(flow.check.firstWrongIndex).toBe(1);
    expect(flow.nextStep?.plain).toBe("2x = 8");
    expect(flow.evidence.join(" ")).toContain("sign-flip");
  });
  it("continueSolution: fully solved chain has no continuation", async () => {
    const flow = await continueSolution(chain("2x + 4 = 12\n2x = 8\nx = 4"));
    expect(flow.continuationSteps).toHaveLength(0);
    expect(flow.nextStep).toBeNull();
  });
});

describe("draft repair loop (FakeLLM)", () => {
  it("wrong draft repaired in 1 attempt with counterexample prompt", async () => {
    const prompts: string[] = [];
    const llm = async (prompt: string) => {
      prompts.push(prompt);
      return "2x = 8\nx = 4";
    };
    const dv = await verifyDraftSolution({
      equation: "2x + 4 = 12",
      variable: "x",
      draftText: "2x = 12 + 4\nx = 8",
      llm,
    });
    expect(dv.valid).toBe(true);
    expect(dv.repairs).toBe(1);
    expect(dv.finalVerified).toBe(true);
    expect(prompts[0]).toContain("differ by");
    expect(prompts[0]).toContain("2x + 4 = 12");
  });
  it("correct draft passes with zero repairs and no LLM call", async () => {
    let calls = 0;
    const dv = await verifyDraftSolution({
      equation: "2x + 4 = 12",
      variable: "x",
      draftText: "2x = 8\nx = 4",
      llm: async () => {
        calls++;
        return "";
      },
    });
    expect(dv.valid).toBe(true);
    expect(dv.repairs).toBe(0);
    expect(calls).toBe(0);
  });
  it("gives up after 3 repairs with honest evidence", async () => {
    let calls = 0;
    const dv = await verifyDraftSolution({
      equation: "2x + 4 = 12",
      variable: "x",
      draftText: "x = 5",
      llm: async () => {
        calls++;
        return "x = 6";
      },
    });
    expect(dv.valid).toBe(false);
    expect(dv.repairs).toBe(3);
    expect(calls).toBe(3);
    expect(dv.evidence.join(" ")).toContain("gave up");
  });
  it("no LLM: wrong draft rejected at repairs=0, never valid", async () => {
    const dv = await verifyDraftSolution({
      equation: "2x + 4 = 12",
      variable: "x",
      draftText: "2x = 12 + 4\nx = 8",
    });
    expect(dv.valid).toBe(false);
    expect(dv.repairs).toBe(0);
    expect(dv.finalVerified).toBe(false);
  });
});

describe("self-consistency over VERIFIED drafts only", () => {
  it("majority among verified answers; wrong drafts don't count", async () => {
    const sc = await selfConsistency({
      equation: "2x + 4 = 12",
      variable: "x",
      drafts: ["2x = 8\nx = 4", "x = 4", "2x = 12 + 4\nx = 8"],
    });
    expect(sc.verifiedCount).toBe(2);
    expect(sc.majority).toEqual({ value: 4, count: 2 });
    expect(sc.disagreements).toEqual([4]);
  });
  it("all-wrong drafts: no majority, zero verified", async () => {
    const sc = await selfConsistency({
      equation: "2x + 4 = 12",
      variable: "x",
      drafts: ["x = 5", "x = 6", "x = 7"],
    });
    expect(sc.verifiedCount).toBe(0);
    expect(sc.majority).toBeNull();
  });
  it("tie between two verified roots: no majority, disagreement shown", async () => {
    const sc = await selfConsistency({
      equation: "x^2 - 5x + 6 = 0",
      variable: "x",
      drafts: ["x = 2", "x = 3"],
    });
    expect(sc.verifiedCount).toBe(2);
    expect(sc.majority).toBeNull();
    expect(sc.disagreements).toHaveLength(2);
  });
});
