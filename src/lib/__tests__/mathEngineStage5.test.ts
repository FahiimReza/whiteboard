import { describe, expect, it } from "vitest";
import {
  balanceCheckOp,
  businessDaysBetweenOp,
  checkEquivalenceOp,
  compoundInterestOp,
  convertUnitsOp,
  daysBetweenOp,
  dimensionsOfOp,
  differentiateOp,
  evaluateOp,
  expandOp,
  integrateOp,
  limitOp,
  matrixOp,
  molarMassOp,
  molesOp,
  parsePoly,
  plotPointsOp,
  ratToString,
  sameDimensionOp,
  simplifyOp,
  simpleInterestOp,
  solveEquationOp,
  statsOp,
  verifySolutionOp,
} from "../copilot/mathCore";
import { mathEngine } from "../copilot/mathEngine";

describe("mathCore evaluate/expand/simplify", () => {
  it("evaluates arithmetic and scoped expressions", () => {
    expect(evaluateOp("2 + 3 * 4")).toEqual({ ok: true, value: 14 });
    expect(evaluateOp("x^2 + 1", { x: 3 }).value).toBe(10);
    expect(evaluateOp("2x", { x: 5 }).value).toBe(10);
  });
  it("rejects overlong expressions", () => {
    expect(evaluateOp("1" + "+1".repeat(150)).ok).toBe(false);
  });
  it("expands polynomials exactly", () => {
    expect(expandOp("2*(x + 3)", "x")).toMatchObject({ ok: true, result: "2x + 6" });
    expect(expandOp("(x + 1)^2", "x").result).toBe("x^2 + 2x + 1");
    expect(expandOp("sin(x)", "x").ok).toBe(false);
  });
  it("simplifies polynomials exactly, falls back to mathjs otherwise", () => {
    expect(simplifyOp("2x + 3x - 1", "x")).toMatchObject({ ok: true, result: "5x - 1" });
    expect(simplifyOp("2 * 3 + 1").ok).toBe(true);
  });
  it("parses polynomial coefficients as exact rationals", () => {
    const p = parsePoly("2x + 4", "x");
    expect(p?.map(ratToString)).toEqual(["4", "2"]);
    const f = parsePoly("x/2 + 1/3", "x");
    expect(f?.map(ratToString)).toEqual(["1/3", "1/2"]);
    expect(parsePoly("sin(x)", "x")).toBeNull();
    expect(parsePoly("x + y", "x")).toBeNull();
  });
});

describe("mathCore checkEquivalence", () => {
  it("proves (a+b)^2 expansion symbolically", () => {
    const r = checkEquivalenceOp("(a + b)^2", "a^2 + 2a*b + b^2");
    expect(r.equal).toBe(true);
  });
  it("rejects non-equivalent expressions", () => {
    expect(checkEquivalenceOp("x + 1", "x + 2").equal).toBe(false);
    expect(checkEquivalenceOp("2x", "x + x").equal).toBe(true);
  });
});

describe("mathCore solve", () => {
  it("solves linear equations exactly (incl. fractions)", () => {
    expect(solveEquationOp("2x + 4 = 12", "x")).toEqual({
      kind: "roots",
      roots: [{ value: 4, exact: "4" }],
    });
    const frac = solveEquationOp("2x = 9", "x");
    expect(frac.kind).toBe("roots");
    if (frac.kind === "roots") {
      expect(frac.roots[0].exact).toBe("9/2");
      expect(frac.roots[0].value).toBeCloseTo(4.5, 12);
    }
    expect(solveEquationOp("2*(x + 3) = 14", "x")).toMatchObject({ kind: "roots", roots: [{ value: 4 }] });
  });
  it("solves quadratics: distinct, double, irrational, no-real roots", () => {
    const two = solveEquationOp("x^2 - 5x + 6 = 0", "x");
    expect(two.kind).toBe("roots");
    if (two.kind === "roots") expect(two.roots.map((r) => r.exact)).toEqual(["2", "3"]);

    const dbl = solveEquationOp("x^2 - 2x + 1 = 0", "x");
    expect(dbl.kind).toBe("roots");
    if (dbl.kind === "roots") expect(dbl.roots).toHaveLength(1);

    const irr = solveEquationOp("x^2 - 2 = 0", "x");
    expect(irr.kind).toBe("roots");
    if (irr.kind === "roots") {
      const vals = irr.roots.map((r) => r.value).sort((a, b) => a - b);
      expect(vals[0]).toBeCloseTo(-Math.SQRT2, 10);
      expect(vals[1]).toBeCloseTo(Math.SQRT2, 10);
    }

    expect(solveEquationOp("x^2 + 1 = 0", "x")).toEqual({ kind: "no-real-roots" });
  });
  it("solves cubics via rational-root deflation (incl. complex-pair case)", () => {
    const c = solveEquationOp("x^3 - 6x^2 + 11x - 6 = 0", "x");
    expect(c.kind).toBe("roots");
    if (c.kind === "roots") expect(c.roots.map((r) => r.value)).toEqual([1, 2, 3]);

    // (x - 2)(x^2 + 1): only ONE real root — must not be swallowed by the
    // deflated quadratic's "no-real-roots" verdict.
    const cp = solveEquationOp("x^3 - 2x^2 + x - 2 = 0", "x");
    expect(cp.kind).toBe("roots");
    if (cp.kind === "roots") expect(cp.roots.map((r) => r.value)).toEqual([2]);
  });
  it("classifies identity / no-solution / unsupported", () => {
    expect(solveEquationOp("x + 1 = 1 + x", "x")).toEqual({ kind: "identity" });
    expect(solveEquationOp("x + 1 = x + 2", "x")).toEqual({ kind: "no-solution" });
    expect(solveEquationOp("sin(x) = 1", "x").kind).toBe("unsupported");
  });
});

describe("mathCore calculus", () => {
  it("differentiates polynomials and trig", () => {
    expect(checkEquivalenceOp(differentiateOp("x^2 + 3x", "x").result ?? "", "2x + 3").equal).toBe(true);
    expect(checkEquivalenceOp(differentiateOp("sin(x)", "x").result ?? "", "cos(x)").equal).toBe(true);
  });
  it("integrates polynomials exactly (indefinite + bounded)", () => {
    expect(integrateOp("3x^2", "x")).toMatchObject({ ok: true, result: "x^3 + C" });
    expect(integrateOp("x^2", "x", { a: 0, b: 3 })).toMatchObject({ ok: true, value: 9 });
  });
  it("integrates non-polynomials numerically (labelled)", () => {
    const r = integrateOp("sin(x)", "x", { a: 0, b: Math.PI });
    expect(r.ok).toBe(true);
    expect(r.numeric).toBe(true);
    expect(r.value).toBeCloseTo(2, 6);
  });
  it("probes limits and reports asymptotes as non-existent", () => {
    const fine = limitOp("x^2", "x", 2);
    expect(fine.exists).toBe(true);
    expect(fine.value).toBeCloseTo(4, 3);
    const removable = limitOp("(x^2 - 1)/(x - 1)", "x", 1);
    expect(removable.exists).toBe(true);
    expect(removable.value).toBeCloseTo(2, 3);
    const blow = limitOp("1/x", "x", 0);
    expect(blow.exists).toBe(false);
  });
});

describe("mathCore verify/matrix/units", () => {
  it("verifySolution by substitution", () => {
    expect(verifySolutionOp("2x + 4 = 12", "x", 4).ok).toBe(true);
    const bad = verifySolutionOp("2x + 4 = 12", "x", 5);
    expect(bad.ok).toBe(false);
    expect(bad.residual).toBeCloseTo(2, 9);
  });
  it("matrix det/inverse/solve", () => {
    expect(matrixOp("det", [[2, 1], [1, 3]])).toMatchObject({ ok: true, det: 5 });
    expect(matrixOp("inverse", [[2, 0], [0, 4]])).toMatchObject({ ok: true, inverse: [[0.5, 0], [0, 0.25]] });
    expect(matrixOp("solve", [[2, 1], [1, 3]], [5, 10])).toMatchObject({ ok: true, solution: [1, 3] });
    expect(matrixOp("det", [[1, 2, 3], [4, 5, 6]]).ok).toBe(false);
  });
  it("converts units and compares dimensions", () => {
    expect(convertUnitsOp(5, "km", "m")).toMatchObject({ ok: true, value: 5000 });
    expect(convertUnitsOp(36, "km/h", "m/s").value).toBeCloseTo(10, 9);
    expect(convertUnitsOp(5, "km", "kg").ok).toBe(false);
    expect(dimensionsOfOp("kg m / s^2")).toMatchObject({ ok: true, dimensions: { mass: 1, length: 1, time: -2 } });
    expect(sameDimensionOp("m", "km")).toMatchObject({ ok: true, same: true });
    expect(sameDimensionOp("m", "s")).toMatchObject({ ok: true, same: false });
  });
});

describe("mathCore stats/finance", () => {
  it("computes stats", () => {
    const s = statsOp([1, 2, 3, 4]);
    expect(s.mean).toBe(2.5);
    expect(s.median).toBe(2.5);
    expect(s.stdevPopulation).toBeCloseTo(Math.sqrt(1.25), 12);
    expect(s.stdevSample).toBeCloseTo(Math.sqrt(5 / 3), 12);
    expect(s.min).toBe(1);
    expect(s.max).toBe(4);
  });
  it("computes exact compound/simple interest", () => {
    expect(compoundInterestOp(1000, 10, 2)).toMatchObject({ amount: 1210, exact: "1210", interest: 210 });
    expect(compoundInterestOp(1000, 12, 1, 12).amount).toBeCloseTo(1126.83, 2);
    expect(simpleInterestOp(2000, 4, 5)).toEqual({ amount: 2400, interest: 400 });
  });
});

describe("mathCore chemistry/dates/plot", () => {
  it("molar mass, balance check, moles", () => {
    expect(molarMassOp("H2O")).toMatchObject({ ok: true, mass: 18.015 });
    expect(molarMassOp("CO2").mass).toBeCloseTo(44.009, 3);
    expect(molarMassOp("Ca(OH)2").mass).toBeCloseTo(74.092, 3);
    expect(balanceCheckOp("2H2 + O2 = 2H2O")).toMatchObject({ ok: true, balanced: true });
    expect(balanceCheckOp("CH4 + 2O2 = CO2 + 2H2O")).toMatchObject({ ok: true, balanced: true });
    expect(balanceCheckOp("H2 + O2 = H2O")).toMatchObject({ ok: true, balanced: false });
    expect(molesOp(36.03, "H2O").moles).toBeCloseTo(2, 6);
  });
  it("dates: UTC day counts and business days (both directions)", () => {
    expect(daysBetweenOp("2026-01-01", "2026-01-31")).toMatchObject({ ok: true, days: 30 });
    expect(daysBetweenOp("2026-02-01", "2026-01-01")).toMatchObject({ ok: true, days: -31 });
    expect(businessDaysBetweenOp("2026-01-05", "2026-01-12")).toMatchObject({ ok: true, days: 5 });
    expect(businessDaysBetweenOp("2026-01-12", "2026-01-05")).toMatchObject({ ok: true, days: -5 });
    expect(daysBetweenOp("not-a-date", "2026-01-01").ok).toBe(false);
  });
  it("samples plot points", () => {
    const pts = plotPointsOp("x^2", "x", -1, 1);
    expect(pts).toHaveLength(51);
    expect(pts?.[0]).toEqual({ x: -1, y: 1 });
    expect(pts?.[25].y).toBeCloseTo(0, 9);
  });
});

describe("mathEngine client (in-process fallback in node)", () => {
  it("dispatches ops through the promise client", async () => {
    const sol = await mathEngine.call("solve", "2x + 4 = 12", "x");
    expect(sol.kind).toBe("roots");
    const ev = await mathEngine.call("evaluate", "2 + 3");
    expect(ev).toMatchObject({ ok: true, value: 5 });
    const ver = await mathEngine.call("verifySolution", "2x + 4 = 12", "x", 4);
    expect(ver.ok).toBe(true);
  });
});
