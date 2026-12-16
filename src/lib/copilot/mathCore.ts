/**
 * Pure CAS core (AI Co-Pilot v2 Stage 5): all offline math operations —
 * polynomial algebra over exact rationals, calculus probes, matrix ops,
 * units/dimensions, stats/finance, chemistry tables, dates.
 * No DOM, no Worker references: safe in vitest (node), in the math Worker
 * (workers/mathWorker.ts), and as the mathEngine client fallback.
 * Moved from agent/skills/math.ts helpers (evaluate/simplify/equivalence/
 * substitution/plot) plus the Stage 5 op set. The math skill is now a thin
 * adapter over mathEngine (worker in the app, this core in tests).
 */
import { create, all, type MathJsStatic } from "mathjs";

const math: MathJsStatic = create(all, { number: "number", epsilon: 1e-9 });

export const MAX_EXPR_LEN = 200;
export const SAMPLE_POINTS = 7;
const CLOSE_ENOUGH = 1e-6;

export function cleanExpr(expr: string): string {
  return expr.replace(/`/g, "").replace(/\$\$/g, "").replace(/\\([()]|\$)/g, "$1").trim();
}

export function safeNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  if (v && typeof v === "object" && "toNumber" in (v as Record<string, unknown>)) {
    const n = (v as { toNumber: () => number }).toNumber();
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Trim float noise for display: 3.0000000004 → "3", 0.3333333333 → "1/3" when exact-ish. */
export function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const r = Math.round(n);
  if (Math.abs(n - r) < 1e-9) return String(r);
  const frac = toFractionApprox(n);
  if (frac) return frac;
  return String(parseFloat(n.toPrecision(10)));
}

function toFractionApprox(n: number): string | null {
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  for (let d = 1; d <= 1000; d++) {
    const p = Math.round(abs * d);
    if (p === 0) continue;
    if (Math.abs(abs - p / d) < 1e-9) {
      return d === 1 ? `${sign}${p}` : `${sign}${p}/${d}`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Exact rationals (bigint) — polynomial coefficients without float drift
// ---------------------------------------------------------------------------

export type Rat = { n: bigint; d: bigint };

function bgcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) { const t = a % b; a = b; b = t; }
  return a === 0n ? 1n : a;
}

export function rat(n: bigint, d: bigint = 1n): Rat {
  if (d === 0n) throw new Error("division by zero");
  if (d < 0n) { n = -n; d = -d; }
  const g = bgcd(n, d);
  return { n: n / g, d: d / g };
}

export const RAT0: Rat = { n: 0n, d: 1n };
export const RAT1: Rat = { n: 1n, d: 1n };

export function ratFromDecimal(s: string): Rat {
  const m = s.trim().match(/^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/);
  if (!m || (m[2] === "" && !m[3])) throw new Error(`not a number: ${s}`);
  const sign = m[1] === "-" ? -1n : 1n;
  const intPart = m[2] || "0";
  const fracPart = m[3] || "";
  let n = BigInt(intPart + fracPart || "0") * sign;
  let d = 10n ** BigInt(fracPart.length);
  const exp = m[4] ? BigInt(m[4]) : 0n;
  if (exp > 0n) n *= 10n ** exp;
  if (exp < 0n) d *= 10n ** (-exp);
  return rat(n, d);
}

export function ratFromNumber(x: number): Rat {
  if (!Number.isFinite(x)) throw new Error("non-finite");
  return ratFromDecimal(String(x));
}

export const ratAdd = (a: Rat, b: Rat): Rat => rat(a.n * b.d + b.n * a.d, a.d * b.d);
export const ratSub = (a: Rat, b: Rat): Rat => rat(a.n * b.d - b.n * a.d, a.d * b.d);
export const ratMul = (a: Rat, b: Rat): Rat => rat(a.n * b.n, a.d * b.d);
export const ratDiv = (a: Rat, b: Rat): Rat => rat(a.n * b.d, a.d * b.n);
export const ratNeg = (a: Rat): Rat => ({ n: -a.n, d: a.d });
export const ratEq = (a: Rat, b: Rat): boolean => a.n === b.n && a.d === b.d;
export const ratIsZero = (a: Rat): boolean => a.n === 0n;
export const ratToNumber = (a: Rat): number => Number(a.n) / Number(a.d);
export const ratToString = (a: Rat): string => (a.d === 1n ? `${a.n}` : `${a.n}/${a.d}`);

export function ratPow(a: Rat, e: number): Rat {
  if (e === 0) return RAT1;
  if (e < 0) return ratPow(rat(a.d, a.n), -e);
  let r = RAT1;
  for (let i = 0; i < e; i++) r = ratMul(r, a);
  return r;
}

function perfectSquare(n: bigint): bigint | null {
  if (n < 0n) return null;
  const x = n;
  // Newton iteration on bigint squares (values are small in practice).
  if (x < 2n) return x;
  let y = x / 2n;
  while (true) {
    const z = (y + x / y) / 2n;
    if (z >= y) break;
    y = z;
  }
  let r = y;
  while ((r + 1n) * (r + 1n) <= n) r++;
  while (r * r > n) r--;
  return r * r === n ? r : null;
}

// ---------------------------------------------------------------------------
// Polynomial algebra over Rat (ascending-coefficient arrays)
// ---------------------------------------------------------------------------

export type Poly = Rat[];

/** Parse an expression into a polynomial in `variable` (exact), or null if
 *  it is not polynomial (functions, other variables, non-integer powers…). */
export function parsePoly(expr: string, variable: string): Poly | null {
  let node: any;
  try {
    node = math.parse(expr);
  } catch {
    return null;
  }
  const toPoly = (n: any): Poly | null => {
    if (!n) return null;
    switch (n.type) {
      case "ConstantNode": {
        const v = n.value;
        if (typeof v === "number") return [ratFromNumber(v)];
        // Fraction / BigNumber constants from mathjs config paths
        try { return [ratFromDecimal(String(v))]; } catch { return null; }
      }
      case "SymbolNode": {
        if (n.name !== variable) return null;
        return [RAT0, RAT1];
      }
      case "ParenthesisNode":
        return toPoly(n.content);
      default:
        break;
    }
    if (n.type === "OperatorNode") {
      const op = n.op;
      const args = n.args;
      if (op === "unaryMinus") {
        const p = toPoly(args[0]);
        return p ? p.map(ratNeg) : null;
      }
      if (op === "unaryPlus") {
        return toPoly(args[0]);
      }
      if (op === "+" || op === "-") {
        const a = toPoly(args[0]);
        const b = toPoly(args[1]);
        if (!a || !b) return null;
        return polyAdd(a, op === "+" ? b : b.map(ratNeg));
      }
      if (op === "*") {
        const a = toPoly(args[0]);
        const b = toPoly(args[1]);
        if (!a || !b) return null;
        return polyMul(a, b);
      }
      if (op === "/") {
        const a = toPoly(args[0]);
        const b = toPoly(args[1]);
        if (!a || !b) return null;
        if (b.length === 1 && !ratIsZero(b[0])) return a.map((c) => ratDiv(c, b[0]));
        return null;
      }
      if (op === "^") {
        const base = toPoly(args[0]);
        const e = toPoly(args[1]);
        if (!base || !e || e.length !== 1) return null;
        const ev = ratToNumber(e[0]);
        if (!Number.isInteger(ev) || ev < 0 || ev > 12) return null;
        if (e[0].d !== 1n) return null;
        return polyPow(base, ev);
      }
      return null;
    }
    return null;
  };
  const p = toPoly(node);
  return p ? trimPoly(p) : null;
}

export function trimPoly(p: Poly): Poly {
  const out = [...p];
  while (out.length > 1 && ratIsZero(out[out.length - 1])) out.pop();
  return out.length ? out : [RAT0];
}

export function polyDegree(p: Poly): number {
  const t = trimPoly(p);
  return t.length === 1 && ratIsZero(t[0]) ? -1 : t.length - 1;
}

export function polyAdd(a: Poly, b: Poly): Poly {
  const len = Math.max(a.length, b.length);
  const out: Rat[] = [];
  for (let i = 0; i < len; i++) {
    out.push(ratAdd(a[i] ?? RAT0, b[i] ?? RAT0));
  }
  return trimPoly(out);
}

export const polySub = (a: Poly, b: Poly): Poly => polyAdd(a, b.map(ratNeg));

export function polyMul(a: Poly, b: Poly): Poly {
  const out: Rat[] = Array(a.length + b.length - 1).fill(null).map(() => RAT0);
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      out[i + j] = ratAdd(out[i + j], ratMul(a[i], b[j]));
    }
  }
  return trimPoly(out);
}

export function polyPow(a: Poly, e: number): Poly {
  let r: Poly = [RAT1];
  for (let i = 0; i < e; i++) r = polyMul(r, a);
  return r;
}

export function polyEval(p: Poly, x: Rat): Rat {
  let acc = RAT0;
  for (let i = p.length - 1; i >= 0; i--) acc = ratAdd(ratMul(acc, x), p[i] ?? RAT0);
  return acc;
}

function latexTerm(c: Rat, deg: number, variable: string): string {
  const abs = c.n < 0n ? ratNeg(c) : c;
  const coeff = ratToString(abs);
  const varPart = deg === 0 ? "" : deg === 1 ? variable : `${variable}^{${deg}}`;
  if (deg > 0 && ratEq(abs, RAT1)) return varPart;
  if (deg === 0) return coeff.includes("/") ? `\\frac{${abs.n}}{${abs.d}}` : coeff;
  const cStr = coeff.includes("/") ? `\\frac{${abs.n}}{${abs.d}}` : coeff;
  return `${cStr}${varPart}`;
}

export function polyToLatex(p: Poly, variable: string): string {
  const t = trimPoly(p);
  const parts: string[] = [];
  for (let d = t.length - 1; d >= 0; d--) {
    const c = t[d];
    if (ratIsZero(c)) continue;
    const term = latexTerm(c, d, variable);
    if (!parts.length) parts.push(c.n < 0n ? `-${term}` : term);
    else parts.push(c.n < 0n ? `- ${term}` : `+ ${term}`);
  }
  return parts.length ? parts.join(" ") : "0";
}

export function polyToPlain(p: Poly, variable: string): string {
  return polyToLatex(p, variable).replace(/\\frac\{(\d+)\}\{(\d+)\}/g, "$1/$2").replace(/\^\{(\d+)\}/g, "^$1");
}

// ---------------------------------------------------------------------------
// Core ops
// ---------------------------------------------------------------------------

export function evaluateOp(expression: string, scope: Record<string, number> = {}): { ok: boolean; value?: number; error?: string } {
  const expr = cleanExpr(expression);
  if (expr.length > MAX_EXPR_LEN) return { ok: false, error: "Expression too long." };
  try {
    const val = math.evaluate(expr, scope);
    const n = safeNumber(val);
    if (n === null) return { ok: false, error: "Expression does not evaluate to a number." };
    return { ok: true, value: n };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Expand a univariate polynomial expression exactly; null when not polynomial. */
export function expandOp(expression: string, variable: string): { ok: boolean; result?: string; latex?: string; error?: string } {
  const p = parsePoly(cleanExpr(expression), variable);
  if (!p) return { ok: false, error: `"${expression}" is not a polynomial in ${variable}.` };
  return { ok: true, result: polyToPlain(p, variable), latex: polyToLatex(p, variable) };
}

export function simplifyOp(expression: string, variable?: string): { ok: boolean; result?: string; error?: string } {
  const expr = cleanExpr(expression);
  if (variable) {
    const p = parsePoly(expr, variable);
    if (p) return { ok: true, result: polyToPlain(p, variable) };
  }
  try {
    return { ok: true, result: String(math.simplify(expr)) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function symbolicEqual(left: string, right: string): boolean {
  // Exact polynomial route first (single shared variable).
  const vars = Array.from(new Set((left + right).match(/[a-zA-Z]/g) ?? []));
  if (vars.length === 1) {
    const a = parsePoly(cleanExpr(left), vars[0]);
    const b = parsePoly(cleanExpr(right), vars[0]);
    if (a && b) return polyDegree(polySub(a, b)) < 0;
  }
  try {
    const simplified = math.simplify(`${left}-(${right})`);
    return String(simplified).replace(/\s+/g, "") === "0";
  } catch {
    return false;
  }
}

const SAMPLE_BASE = [-9.3, -4.7, -1.3, 0.37, 1.9, 4.2, 8.6];

function numericEqual(left: string, right: string): { pass: number; samples: number } {
  const vars = Array.from(new Set((left + "\n" + right).match(/[a-zA-Z]/g) ?? [])) as string[];
  let pass = 0;
  for (let i = 0; i < SAMPLE_POINTS; i++) {
    const scope: Record<string, number> = {};
    vars.forEach((v, vi) => { scope[v] = SAMPLE_BASE[i] + vi * 0.61; });
    try {
      const a = safeNumber(math.evaluate(left, scope));
      const b = safeNumber(math.evaluate(right, scope));
      if (a != null && b != null && Math.abs(a - b) <= CLOSE_ENOUGH * Math.max(1, Math.abs(a), Math.abs(b))) pass += 1;
    } catch {
      // sample skipped (counts as not passed, same as the legacy skill)
    }
  }
  return { pass, samples: SAMPLE_POINTS };
}

export type EquivalenceResult = { symbolic: boolean; pass: number; samples: number; equal: boolean };

export function checkEquivalenceOp(left: string, right: string): EquivalenceResult {
  const sym = symbolicEqual(left, right);
  const num = numericEqual(left, right);
  return { symbolic: sym, pass: num.pass, samples: num.samples, equal: sym || num.pass >= num.samples - 1 };
}

export type SolveResult =
  | { kind: "roots"; roots: { value: number; exact?: string }[] }
  | { kind: "identity" }
  | { kind: "no-solution" }
  | { kind: "no-real-roots" }
  | { kind: "unsupported"; error: string };

function sqrtRat(r: Rat): Rat | null {
  if (r.n < 0n) return null;
  const sn = perfectSquare(r.n);
  const sd = perfectSquare(r.d);
  if (sn === null || sd === null) return null;
  return rat(sn, sd);
}

function solveQuadratic(p: Poly): SolveResult {
  // p ascending: p[2]x^2 + p[1]x + p[0]
  const a = p[2];
  const b = p[1] ?? RAT0;
  const c = p[0] ?? RAT0;
  const d = ratSub(ratMul(b, b), ratMul(rat(4n), ratMul(a, c)));
  if (d.n < 0n) return { kind: "no-real-roots" };
  const sq = sqrtRat(d);
  const twoA = ratMul(rat(2n), a);
  if (sq) {
    const r1 = ratDiv(ratNeg(ratAdd(b, sq)), twoA);
    const r2 = ratDiv(ratSub(sq, b), twoA);
    const roots = ratEq(r1, r2)
      ? [{ value: ratToNumber(r1), exact: ratToString(r1) }]
      : [
          { value: ratToNumber(r1), exact: ratToString(r1) },
          { value: ratToNumber(r2), exact: ratToString(r2) },
        ];
    return { kind: "roots", roots };
  }
  const f = ratToNumber(d);
  const fa = ratToNumber(a), fb = ratToNumber(b);
  const s = Math.sqrt(f);
  const v1 = (-fb - s) / (2 * fa);
  const v2 = (-fb + s) / (2 * fa);
  return { kind: "roots", roots: [{ value: v1 }, { value: v2 }] };
}

function divisors(n: bigint): bigint[] {
  const out: bigint[] = [];
  const v = n < 0n ? -n : n;
  for (let i = 1n; i * i <= v; i++) {
    if (v % i === 0n) { out.push(i); if (i !== v / i) out.push(v / i); }
  }
  return out;
}

/** Rational roots of a polynomial (exact), ascending. */
export function rationalRoots(p: Poly): Rat[] {
  const t = trimPoly(p);
  const roots: Rat[] = [];
  if (t.length < 2) return roots;
  // Factor out x^k.
  let k = 0;
  while (k < t.length - 1 && ratIsZero(t[k])) k++;
  if (k > 0) roots.push(RAT0);
  const q = t.slice(k);
  // Scale to integers by lcm of denominators.
  let lcm = 1n;
  for (const c of q) lcm = (lcm * c.d) / bgcd(lcm, c.d);
  const ints = q.map((c) => c.n * (lcm / c.d));
  const a0 = ints[0];
  const an = ints[ints.length - 1];
  if (a0 === 0n || ints.length < 2) return roots;
  const ps = divisors(a0);
  const qs = divisors(an);
  if (ps.length * qs.length > 500) return roots; // pathological; skip
  const seen = new Set<string>();
  for (const pv of ps) {
    for (const qv of qs) {
      for (const sgn of [1n, -1n]) {
        const r = rat(sgn * pv, qv);
        const key = ratToString(r);
        if (seen.has(key)) continue;
        seen.add(key);
        if (ratIsZero(polyEval(t, r))) roots.push(r);
      }
    }
  }
  roots.sort((x, y) => (x.n * y.d < y.n * x.d ? -1 : 1));
  return roots;
}

export function solveEquationOp(equation: string, variable: string): SolveResult {
  const clean = cleanExpr(equation);
  const parts = clean.split("=");
  if (parts.length !== 2) return { kind: "unsupported", error: "Expected exactly one '='." };
  const lp = parsePoly(parts[0], variable);
  const rp = parsePoly(parts[1], variable);
  if (!lp || !rp) {
    // Linear fallback probe (non-polynomial but affine in the variable).
    const fb = solveLinearFallback(parts[0], parts[1], variable);
    if (fb) return fb;
    return { kind: "unsupported", error: `"${equation}" is not polynomial in ${variable}.` };
  }
  const diff = polySub(lp, rp);
  const deg = polyDegree(diff);
  if (deg < 0) return { kind: "identity" };
  if (deg === 0) return { kind: "no-solution" };
  if (deg === 1) {
    const r = ratDiv(ratNeg(diff[0]), diff[1]);
    return { kind: "roots", roots: [{ value: ratToNumber(r), exact: ratToString(r) }] };
  }
  if (deg === 2) return solveQuadratic(diff);
  if (deg === 3) {
    const rs = rationalRoots(diff);
    if (!rs.length) return { kind: "unsupported", error: "Cubic has no rational root (numeric solving not attempted)." };
    const r = rs[0];
    // Deflate by (x - r): synthetic division.
    const coeffs = [...diff].reverse();
    const q: Rat[] = [coeffs[0]];
    for (let i = 1; i < coeffs.length - 1; i++) q.push(ratAdd(coeffs[i], ratMul(q[i - 1], r)));
    const quad: Poly = [q[2], q[1], q[0]]; // ascending: const, x, x^2
    const rest = solveQuadratic(quad);
    if (rest.kind === "no-real-roots") {
      // The rational root is the cubic's only real root (complex pair deflated).
      return { kind: "roots", roots: [{ value: ratToNumber(r), exact: ratToString(r) }] };
    }
    if (rest.kind !== "roots") return rest;
    const roots = [{ value: ratToNumber(r), exact: ratToString(r) }, ...rest.roots];
    roots.sort((x, y) => x.value - y.value);
    // Deduplicate a double root: deflated quadratic may repeat r.
    const dedup = roots.filter((v, i) => i === 0 || Math.abs(v.value - roots[i - 1].value) > 1e-12);
    return { kind: "roots", roots: dedup };
  }
  return { kind: "unsupported", error: `Degree ${deg} equations are not solvable by this engine.` };
}

function solveLinearFallback(lhs: string, rhs: string, variable: string): SolveResult | null {
  try {
    const f = (x: number) => {
      const a = safeNumber(math.evaluate(lhs, { [variable]: x }));
      const b = safeNumber(math.evaluate(rhs, { [variable]: x }));
      return a != null && b != null ? a - b : null;
    };
    const f0 = f(0), f1 = f(1), f2 = f(2);
    if (f0 === null || f1 === null || f2 === null) return null;
    const a = f1 - f0;
    if (Math.abs(a) < 1e-12) return null;
    if (Math.abs(f2 - (f0 + 2 * a)) > 1e-6 * Math.max(1, Math.abs(f2))) return null; // not affine
    const x = -f0 / a;
    return { kind: "roots", roots: [{ value: x }] };
  } catch {
    return null;
  }
}

export function differentiateOp(expression: string, variable: string): { ok: boolean; result?: string; error?: string } {
  try {
    const d = math.derivative(cleanExpr(expression), variable);
    const s = math.simplify(d);
    return { ok: true, result: String(s) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function integrateOp(
  expression: string,
  variable: string,
  bounds?: { a: number; b: number },
): { ok: boolean; result?: string; value?: number; numeric?: boolean; error?: string } {
  const p = parsePoly(cleanExpr(expression), variable);
  if (p) {
    const anti: Rat[] = [RAT0];
    for (let i = 0; i < p.length; i++) anti.push(ratDiv(p[i], rat(BigInt(i + 1))));
    const result = `${polyToPlain(trimPoly(anti), variable)} + C`;
    if (bounds) {
      const A = ratFromNumber(bounds.a);
      const B = ratFromNumber(bounds.b);
      const v = ratToNumber(ratSub(polyEval(anti, B), polyEval(anti, A)));
      return { ok: true, result, value: v };
    }
    return { ok: true, result };
  }
  if (bounds) {
    // Simpson's rule (labelled numeric — plan requirement).
    const n = 200;
    const h = (bounds.b - bounds.a) / n;
    let sum = 0;
    for (let i = 0; i <= n; i++) {
      const x = bounds.a + i * h;
      let y: number | null = null;
      try {
        y = safeNumber(math.evaluate(cleanExpr(expression), { [variable]: x }));
      } catch {
        // evaluate threw (singular point): y stays null
      }
      if (y === null) return { ok: false, error: `Cannot evaluate at x=${x}.` };
      const w = i === 0 || i === n ? 1 : i % 2 === 1 ? 4 : 2;
      sum += w * y;
    }
    return { ok: true, value: (sum * h) / 3, numeric: true };
  }
  return { ok: false, error: "No closed-form antiderivative found; give bounds for a numeric integral." };
}

export type LimitResult = { exists: boolean; value?: number; approximate: true; reason?: string };

export function limitOp(expression: string, variable: string, at: number): LimitResult {
  const expr = cleanExpr(expression);
  const hs = [1e-2, 1e-4, 1e-6, 1e-8];
  const sides: number[][] = [[], []];
  for (const h of hs) {
    for (let s = 0; s < 2; s++) {
      const x = at + (s === 0 ? -h : h);
      let v: number | null = null;
      try {
        v = safeNumber(math.evaluate(expr, { [variable]: x }));
      } catch {
        // evaluate threw: v stays null
      }
      if (v === null || !Number.isFinite(v) || Math.abs(v) > 1e12) {
        return { exists: false, approximate: true, reason: `From the ${s === 0 ? "left" : "right"} the values blow up near ${variable} = ${at} (asymptote).` };
      }
      sides[s].push(v);
    }
  }
  const conv = (arr: number[]) => Math.abs(arr[3] - arr[2]) <= Math.abs(arr[2] - arr[1]) * 0.1 + 1e-9;
  const left = sides[0][3];
  const right = sides[1][3];
  if (conv(sides[0]) && conv(sides[1]) && Math.abs(left - right) <= 1e-4 * Math.max(1, Math.abs(left))) {
    return { exists: true, value: (left + right) / 2, approximate: true };
  }
  return { exists: false, approximate: true, reason: `Left-hand values approach ${fmtNum(left)} but right-hand values approach ${fmtNum(right)} (or fail to settle).` };
}

export function verifySolutionOp(
  equation: string,
  variable: string,
  value: number,
): { ok: boolean; residual: number | null; error?: string } {
  const parts = cleanExpr(equation).split("=");
  if (parts.length !== 2) return { ok: false, residual: null, error: "Expected exactly one '='." };
  try {
    const scope = { [variable]: value };
    const a = safeNumber(math.evaluate(parts[0], scope));
    const b = safeNumber(math.evaluate(parts[1], scope));
    if (a === null || b === null) return { ok: false, residual: null, error: "Substitution did not evaluate." };
    const residual = a - b;
    const ok = Math.abs(residual) <= CLOSE_ENOUGH * Math.max(1, Math.abs(a), Math.abs(b));
    return { ok, residual };
  } catch (e) {
    return { ok: false, residual: null, error: e instanceof Error ? e.message : String(e) };
  }
}

export type MatrixResult =
  | { ok: true; det?: number; inverse?: number[][]; solution?: number[] }
  | { ok: false; error: string };

export function matrixOp(
  op: "det" | "inverse" | "solve",
  a: number[][],
  b?: number[],
): MatrixResult {
  try {
    const A = math.matrix(a);
    if (op === "det") {
      if (a.length !== a[0]?.length) return { ok: false, error: "Matrix must be square for det." };
      const d = safeNumber(math.det(A));
      return d === null ? { ok: false, error: "det did not evaluate." } : { ok: true, det: d };
    }
    if (op === "inverse") {
      const inv = math.inv(A) as unknown as { toJSON?: () => { data: number[][] }; valueOf?: () => number[][] };
      const data = inv.toJSON ? inv.toJSON().data : (inv.valueOf ? inv.valueOf() : null);
      if (!data) return { ok: false, error: "inverse did not evaluate." };
      return { ok: true, inverse: data.map((row) => row.map((v) => parseFloat(Number(v).toPrecision(10)))) };
    }
    if (!b) return { ok: false, error: "solve needs a right-hand side vector." };
    const x = math.lusolve(A, math.matrix(b)) as unknown as { toJSON?: () => { data: number[][] }; valueOf?: () => number[][] };
    const data = x.toJSON ? x.toJSON().data : (x.valueOf ? x.valueOf() : null);
    if (!data) return { ok: false, error: "solve did not evaluate." };
    return { ok: true, solution: data.flat().map((v) => parseFloat(Number(v).toPrecision(10))) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function convertUnitsOp(value: number, from: string, to: string): { ok: boolean; value?: number; error?: string } {
  try {
    const n = math.unit(value, from).to(to).toNumber();
    return { ok: true, value: n };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const DIMENSION_NAMES = ["mass", "length", "time", "current", "temperature", "luminousIntensity", "amount", "angle", "solidAngle"] as const;

/** Dimension exponents of a unit string (mathjs `Unit.dimensions` array). */
export function dimensionsOfOp(unitStr: string): { ok: boolean; dimensions?: Record<string, number>; error?: string } {
  try {
    const u = math.unit(1, unitStr) as unknown as { dimensions?: unknown };
    const dims = u.dimensions;
    if (Array.isArray(dims)) {
      const out: Record<string, number> = {};
      dims.forEach((v, i) => {
        if (typeof v === "number" && v !== 0) out[DIMENSION_NAMES[i] ?? `dim${i}`] = v;
      });
      return { ok: true, dimensions: out };
    }
    if (dims && typeof dims === "object") {
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(dims as Record<string, unknown>)) {
        if (typeof v === "number" && v !== 0) out[k] = v;
      }
      return { ok: true, dimensions: out };
    }
    return { ok: false, error: "Could not determine dimensions." };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function sameDimensionOp(a: string, b: string): { ok: boolean; same?: boolean; error?: string } {
  const da = dimensionsOfOp(a);
  const db = dimensionsOfOp(b);
  if (!da.ok || !db.ok) return { ok: false, error: da.error ?? db.error ?? "unknown unit" };
  const ka = Object.keys(da.dimensions ?? {}).sort();
  const kb = Object.keys(db.dimensions ?? {}).sort();
  const same = ka.length === kb.length && ka.every((k) => (db.dimensions?.[k] ?? 0) === da.dimensions?.[k]);
  return { ok: true, same };
}

// ---------------------------------------------------------------------------
// Statistics & finance (exact Fraction-backed where it matters)
// ---------------------------------------------------------------------------

export function statsOp(values: number[]): { mean: number; median: number; stdevPopulation: number; stdevSample: number; min: number; max: number } {
  const sorted = [...values].sort((x, y) => x - y);
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const ss = values.reduce((s, v) => s + (v - mean) ** 2, 0);
  return {
    mean,
    median,
    stdevPopulation: Math.sqrt(ss / values.length),
    stdevSample: values.length > 1 ? Math.sqrt(ss / (values.length - 1)) : 0,
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

export function compoundInterestOp(
  principal: number,
  annualRatePct: number,
  years: number,
  compoundsPerYear = 1,
): { amount: number; exact: string; interest: number } {
  const P = ratFromNumber(principal);
  const r = ratDiv(ratFromNumber(annualRatePct), ratMul(ratFromDecimal("100"), rat(BigInt(compoundsPerYear))));
  const base = ratAdd(RAT1, r);
  const periods = compoundsPerYear * years;
  if (!Number.isInteger(periods) || periods < 0) {
    // Fractional periods: float pow (labelled by the rounded cents result).
    const amount = Math.round(principal * Math.pow(ratToNumber(base), periods) * 100) / 100;
    return { amount, exact: String(amount), interest: Math.round((amount - principal) * 100) / 100 };
  }
  const factor = ratPow(base, periods);
  const amt = ratMul(P, factor);
  const amount = Math.round(ratToNumber(amt) * 100) / 100;
  return { amount, exact: ratToString(amt), interest: Math.round((amount - principal) * 100) / 100 };
}

export function simpleInterestOp(principal: number, annualRatePct: number, years: number): { amount: number; interest: number } {
  const interest = (principal * annualRatePct * years) / 100;
  return { amount: Math.round((principal + interest) * 100) / 100, interest: Math.round(interest * 100) / 100 };
}

// ---------------------------------------------------------------------------
// Chemistry: element table, molar mass, balance check, moles
// ---------------------------------------------------------------------------

export const ELEMENTS: Record<string, number> = {
  H: 1.008, He: 4.003, Li: 6.94, Be: 9.012, B: 10.81, C: 12.011, N: 14.007,
  O: 15.999, F: 18.998, Ne: 20.18, Na: 22.99, Mg: 24.305, Al: 26.982, Si: 28.085,
  P: 30.974, S: 32.06, Cl: 35.45, K: 39.098, Ca: 40.078, Mn: 54.938, Fe: 55.845,
  Co: 58.933, Ni: 58.693, Cu: 63.546, Zn: 65.38, Br: 79.904, Ag: 107.868,
  I: 126.904, Au: 196.967, Pb: 207.2, Hg: 200.59,
};

function parseFormulaCounts(formula: string, start: number): { counts: Record<string, number>; next: number } {
  const counts: Record<string, number> = {};
  let i = start;
  while (i < formula.length) {
    const ch = formula[i];
    if (ch === ")") break;
    if (ch === "(") {
      const inner = parseFormulaCounts(formula, i + 1);
      i = inner.next + 1; // skip ')'
      let mult = 1;
      const m = formula.slice(i).match(/^\d+/);
      if (m) { mult = parseInt(m[0], 10); i += m[0].length; }
      for (const [el, n] of Object.entries(inner.counts)) counts[el] = (counts[el] ?? 0) + n * mult;
      continue;
    }
    const m = formula.slice(i).match(/^[A-Z][a-z]?/);
    if (!m) throw new Error(`Cannot parse formula at "${formula.slice(i)}".`);
    const el = m[0];
    if (!(el in ELEMENTS)) throw new Error(`Unknown element "${el}".`);
    i += el.length;
    let n = 1;
    const dm = formula.slice(i).match(/^\d+/);
    if (dm) { n = parseInt(dm[0], 10); i += dm[0].length; }
    counts[el] = (counts[el] ?? 0) + n;
  }
  return { counts, next: i };
}

export function formulaAtomCounts(formula: string): Record<string, number> {
  const f = formula.replace(/·/g, "").replace(/\s+/g, "");
  const { counts, next } = parseFormulaCounts(f, 0);
  if (next !== f.length) throw new Error(`Trailing characters in formula "${formula}".`);
  return counts;
}

export function molarMassOp(formula: string): { ok: boolean; mass?: number; error?: string } {
  try {
    const counts = formulaAtomCounts(formula);
    let mass = 0;
    for (const [el, n] of Object.entries(counts)) mass += ELEMENTS[el] * n;
    return { ok: true, mass: Math.round(mass * 1000) / 1000 };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function sideAtomCounts(side: string): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const term of side.split("+")) {
    const t = term.trim();
    if (!t) continue;
    const m = t.match(/^(\d+)\s*(.+)$/);
    const coef = m ? parseInt(m[1], 10) : 1;
    const formula = m ? m[2].trim() : t;
    const counts = formulaAtomCounts(formula);
    for (const [el, n] of Object.entries(counts)) totals[el] = (totals[el] ?? 0) + n * coef;
  }
  return totals;
}

export function balanceCheckOp(equation: string): { ok: boolean; balanced?: boolean; left?: Record<string, number>; right?: Record<string, number>; error?: string } {
  const sides = equation.replace(/->/g, "=").split("=");
  if (sides.length !== 2) return { ok: false, error: "Expected '<reactants> = <products>'." };
  const [l, r] = sides;
  try {
    const left = sideAtomCounts(l);
    const right = sideAtomCounts(r);
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    const balanced = [...keys].every((k) => (left[k] ?? 0) === (right[k] ?? 0));
    return { ok: true, balanced, left, right };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function molesOp(massGrams: number, formula: string): { ok: boolean; moles?: number; molarMass?: number; error?: string } {
  const mm = molarMassOp(formula);
  if (!mm.ok || mm.mass == null) return { ok: false, error: mm.error ?? "unknown formula" };
  return { ok: true, moles: Math.round((massGrams / mm.mass) * 1e6) / 1e6, molarMass: mm.mass };
}

// ---------------------------------------------------------------------------
// Dates (UTC)
// ---------------------------------------------------------------------------

function parseISODate(s: string): number {
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error(`Expected YYYY-MM-DD, got "${s}".`);
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return ms;
}

export function daysBetweenOp(a: string, b: string): { ok: boolean; days?: number; error?: string } {
  try {
    return { ok: true, days: Math.round((parseISODate(b) - parseISODate(a)) / 86400000) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Business days (Mon–Fri) in (a, b] — standard convention. */
export function businessDaysBetweenOp(a: string, b: string): { ok: boolean; days?: number; error?: string } {
  try {
    const start = parseISODate(a);
    const end = parseISODate(b);
    const [lo, hi, sign] = end >= start ? [start, end, 1] : [end, start, -1];
    let count = 0;
    for (let t = lo + 86400000; t <= hi; t += 86400000) {
      const dow = new Date(t).getUTCDay();
      if (dow >= 1 && dow <= 5) count++;
    }
    return { ok: true, days: sign * count };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function plotPointsOp(expression: string, x: string, xMin: number, xMax: number): { x: number; y: number }[] | null {
  try {
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i <= 50; i++) {
      const xv = xMin + ((xMax - xMin) * i) / 50;
      const y = safeNumber(math.evaluate(cleanExpr(expression), { [x]: xv }));
      if (y === null) return null;
      pts.push({ x: xv, y });
    }
    return pts;
  } catch {
    return null;
  }
}

/** Dispatch table shared by the Worker and the in-process fallback. */
export const MATH_OPS = {
  evaluate: evaluateOp,
  expand: expandOp,
  simplify: simplifyOp,
  checkEquivalence: checkEquivalenceOp,
  verifySolution: verifySolutionOp,
  solve: solveEquationOp,
  differentiate: differentiateOp,
  integrate: integrateOp,
  limit: limitOp,
  matrix: matrixOp,
  convertUnits: convertUnitsOp,
  dimensionsOf: dimensionsOfOp,
  sameDimension: sameDimensionOp,
  stats: statsOp,
  compoundInterest: compoundInterestOp,
  simpleInterest: simpleInterestOp,
  molarMass: molarMassOp,
  balanceCheck: balanceCheckOp,
  moles: molesOp,
  daysBetween: daysBetweenOp,
  businessDaysBetween: businessDaysBetweenOp,
  plotPoints: plotPointsOp,
  parsePoly: (expr: string, variable: string) => {
    const p = parsePoly(cleanExpr(expr), variable);
    return p ? { ok: true, coeffs: p.map(ratToString) } : { ok: false, error: "not polynomial" };
  },
} as const;

export type MathOpName = keyof typeof MATH_OPS;
