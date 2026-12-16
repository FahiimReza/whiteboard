import { describe, expect, it } from "vitest";
import data from "../../../qa/math60.json";
import {
  balanceCheckOp,
  businessDaysBetweenOp,
  checkEquivalenceOp,
  compoundInterestOp,
  convertUnitsOp,
  daysBetweenOp,
  differentiateOp,
  evaluateOp,
  integrateOp,
  limitOp,
  matrixOp,
  molarMassOp,
  molesOp,
  simpleInterestOp,
  solveEquationOp,
  statsOp,
} from "../copilot/mathCore";

type Problem = {
  id: string;
  kind: string;
  equation?: string;
  variable?: string;
  expectedRoots?: number[];
  expectedKind?: string;
  expression?: string;
  expected?: number | boolean;
  value?: number;
  from?: string;
  to?: string;
  expectedText?: string;
  bounds?: [number, number];
  at?: number;
  matrix?: number[][];
  rhs?: number[];
  values?: number[];
  expectedMean?: number;
  expectedMedian?: number;
  principal?: number;
  rate?: number;
  years?: number;
  compoundsPerYear?: number;
  formula?: string;
  mass?: number;
  a?: string;
  b?: string;
  left?: string;
  right?: string;
};

const problems = (data as { problems: Problem[] }).problems;

const approx = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));

function rootsMatch(got: number[], expected: number[]): boolean {
  const g = [...got].sort((x, y) => x - y);
  const e = [...expected].sort((x, y) => x - y);
  return g.length === e.length && g.every((v, i) => approx(v, e[i]));
}

function checkProblem(p: Problem): { ok: boolean; detail: string } {
  const fail = (detail: string) => ({ ok: false, detail });
  switch (p.kind) {
    case "solve": {
      const r = solveEquationOp(p.equation!, p.variable ?? "x");
      if (p.expectedKind) return r.kind === p.expectedKind ? { ok: true, detail: "" } : fail(`kind=${r.kind} want ${p.expectedKind}`);
      if (r.kind !== "roots") return fail(`kind=${r.kind}`);
      return rootsMatch(r.roots.map((x) => x.value), p.expectedRoots!) ? { ok: true, detail: "" } : fail(JSON.stringify(r.roots));
    }
    case "evaluate": {
      const r = evaluateOp(p.expression!);
      return r.ok && r.value != null && approx(r.value, p.expected as number) ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "convert": {
      const r = convertUnitsOp(p.value!, p.from!, p.to!);
      return r.ok && r.value != null && approx(r.value, p.expected as number) ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "differentiate": {
      const r = differentiateOp(p.expression!, p.variable ?? "x");
      if (!r.ok || !r.result) return fail(JSON.stringify(r));
      return checkEquivalenceOp(r.result, p.expectedText!).equal ? { ok: true, detail: "" } : fail(r.result);
    }
    case "integrate": {
      if (p.bounds) {
        const r = integrateOp(p.expression!, p.variable ?? "x", { a: p.bounds[0], b: p.bounds[1] });
        if (!r.ok || r.value == null) return fail(JSON.stringify(r));
        return approx(r.value, p.expected as number, 1e-5) ? { ok: true, detail: "" } : fail(String(r.value));
      }
      const r = integrateOp(p.expression!, p.variable ?? "x");
      if (!r.ok || !r.result) return fail(JSON.stringify(r));
      const stripped = r.result.replace(/\s*\+ C$/, "");
      return checkEquivalenceOp(stripped, p.expectedText!).equal ? { ok: true, detail: "" } : fail(r.result);
    }
    case "limit": {
      const r = limitOp(p.expression!, p.variable ?? "x", p.at!);
      return r.exists && r.value != null && approx(r.value, p.expected as number, 1e-3) ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "det": {
      const r = matrixOp("det", p.matrix!);
      return r.ok && r.det != null && approx(r.det, p.expected as number) ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "solveLinear": {
      const r = matrixOp("solve", p.matrix!, p.rhs!);
      return r.ok && r.solution && rootsMatch(r.solution, p.expectedRoots!) ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "stats": {
      const r = statsOp(p.values!);
      return approx(r.mean, p.expectedMean!) && approx(r.median, p.expectedMedian!) ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "compound": {
      const r = compoundInterestOp(p.principal!, p.rate!, p.years!, p.compoundsPerYear ?? 1);
      return approx(r.amount, p.expected as number, 1e-9) ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "simple": {
      const r = simpleInterestOp(p.principal!, p.rate!, p.years!);
      return approx(r.amount, p.expected as number, 1e-9) ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "molarMass": {
      const r = molarMassOp(p.formula!);
      return r.ok && r.mass != null && approx(r.mass, p.expected as number) ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "balance": {
      const r = balanceCheckOp(p.equation!);
      return r.ok && r.balanced === p.expected ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "moles": {
      const r = molesOp(p.mass!, p.formula!);
      return r.ok && r.moles != null && approx(r.moles, p.expected as number) ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "days": {
      const r = daysBetweenOp(p.a!, p.b!);
      return r.ok && r.days === p.expected ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "businessDays": {
      const r = businessDaysBetweenOp(p.a!, p.b!);
      return r.ok && r.days === p.expected ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    case "equivalence": {
      const r = checkEquivalenceOp(p.left!, p.right!);
      return r.equal === p.expected ? { ok: true, detail: "" } : fail(JSON.stringify(r));
    }
    default:
      return fail(`unknown kind ${p.kind}`);
  }
}

describe("qa/math60 — engine-only accuracy", () => {
  it("contains exactly 60 problems", () => {
    expect(problems).toHaveLength(60);
    expect(new Set(problems.map((p) => p.id)).size).toBe(60);
  });

  it("engine answers every problem correctly", () => {
    const failures: string[] = [];
    let correct = 0;
    for (const p of problems) {
      const r = checkProblem(p);
      if (r.ok) correct++;
      else failures.push(`${p.id} (${p.kind}): ${r.detail}`);
    }
    // Measured accuracy is printed for the Stage 7 comparison file.
    console.log(`math60 engine-only accuracy: ${correct}/${problems.length} (${((correct / problems.length) * 100).toFixed(1)}%)`);
    expect(failures).toEqual([]);
    expect(correct).toBe(problems.length);
  });
});
