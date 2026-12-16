/**
 * Step-checking solver flow (AI Co-Pilot v2 Stage 5, plan lines 421–428).
 *
 * Pure orchestration over the CAS engine (mathEngine — Worker in the app,
 * mathCore fallback in tests): locate the user's stop point in a chain of
 * equation steps (note lines and/or Stage 3 ink transcriptions), verify each
 * consecutive step (constant-ratio sampled equivalence, or identical root
 * sets), classify the first wrong step, generate canonical verified steps,
 * and repair model drafts with engine counterexamples (max 3 repairs).
 * The final answer is only ever trusted after substitution (verifySolution).
 *
 * This module deliberately does NOT import mathCore at runtime (it would
 * pull mathjs onto the main thread, defeating the Worker); type-only
 * imports are erased. Small local number/line helpers mirror mathCore's.
 */
import { mathEngine, type MathEngine } from "./mathEngine";
import type { SolveResult } from "./mathCore";

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export type EquationStep = { lhs: string; rhs: string; raw: string; source: "note" | "ink" | "draft" };

export type MistakeKind = "sign-flip" | "distribution" | "arithmetic" | "dropped-term" | "other";

export type Counterexample = {
  variable: string;
  value: number;
  prevResidual: number | null;
  residual: number | null;
};

export type StepCheck = {
  index: number; // chain index (>=1) of the step being checked
  valid: boolean;
  mistake?: MistakeKind;
  explanation?: string;
  counterexample?: Counterexample;
};

export type ChainCheck = {
  variable: string;
  valid: boolean[];
  firstWrongIndex: number | null; // chain index of first invalid step
  stopIndex: number; // chain index of the last valid step (where the user stopped)
  stepChecks: StepCheck[];
};

export type CanonicalStep = { plain: string; latex: string; annotation: string };

export type EngineStepsResult = {
  steps: CanonicalStep[];
  solution: SolveResult;
  finalVerified: boolean;
  evidence: string[];
};

export type SolveFlowResult = {
  variable: string;
  chain: EquationStep[];
  check: ChainCheck;
  canonical: EngineStepsResult;
  continuationSteps: CanonicalStep[];
  nextStep: CanonicalStep | null;
  evidence: string[];
};

export type DraftVerification = {
  valid: boolean;
  repairs: number;
  steps: string[];
  claimedRoots: number[];
  finalVerified: boolean;
  firstWrongIndex: number | null;
  counterexample: Counterexample | null;
  evidence: string[];
};

export type SelfConsistencyResult = {
  perDraft: { claimed: number | null; verified: boolean }[];
  verifiedCount: number;
  majority: { value: number; count: number } | null;
  disagreements: number[];
};

/* ------------------------------------------------------------------ */
/* Local pure helpers (mirrors of mathCore formatting, no mathjs)     */
/* ------------------------------------------------------------------ */

const SAMPLE_POINTS = [-9.3, -4.7, -1.3, 0.37, 1.9, 4.2, 8.6];

function cleanExpr(expr: string): string {
  // Strip LaTeX delimiters \( \) $$ entirely (unlike mathCore.cleanExpr,
  // which keeps the parens — right for single expressions, wrong when a
  // whole equation line is wrapped and then split on '=').
  return expr.replace(/`/g, "").replace(/\\[()$]/g, "").replace(/\$/g, "").trim();
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const r = Math.round(n);
  if (Math.abs(n - r) < 1e-9) return String(r);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  for (let d = 1; d <= 1000; d++) {
    const p = Math.round(abs * d);
    if (p > 0 && Math.abs(abs - p / d) < 1e-10) return d === 1 ? `${sign}${p}` : `${sign}${p}/${d}`;
  }
  return String(parseFloat(n.toPrecision(10)));
}

/** "9/2" → 4.5, "-3" → -3 (engine parsePoly returns rational strings). */
function ratStrToNumber(s: string): number {
  const m = s.trim().match(/^([+-]?\d+)(?:\/(\d+))?$/);
  if (!m) return Number(s);
  const num = Number(m[1]);
  return m[2] ? num / Number(m[2]) : num;
}

function latexifyPlain(plain: string): string {
  return plain
    .replace(/(\d+)\/(\d+)/g, "\\frac{$1}{$2}")
    .replace(/\^(\d)/g, "^{$1}");
}

function fmtPolyPlain(coeffsAsc: number[], variable: string): string {
  const terms: string[] = [];
  for (let d = coeffsAsc.length - 1; d >= 0; d--) {
    const c = coeffsAsc[d];
    if (Math.abs(c) < 1e-12) continue;
    const abs = Math.abs(c);
    let body: string;
    if (d === 0) body = fmtNum(abs);
    else if (d === 1) body = abs === 1 ? variable : `${fmtNum(abs)}${variable}`;
    else body = abs === 1 ? `${variable}^${d}` : `${fmtNum(abs)}${variable}^${d}`;
    if (!terms.length) terms.push(c < 0 ? `-${body}` : body);
    else terms.push(c < 0 ? `- ${body}` : `+ ${body}`);
  }
  return terms.length ? terms.join(" ") : "0";
}

/** Split on top-level + / - (paren depth 0), keeping signs attached to terms. */
function splitTopLevel(expr: string): string[] {
  const terms: string[] = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if ((ch === "+" || ch === "-") && depth === 0 && cur.trim() !== "") {
      terms.push(cur.trim());
      cur = ch;
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) terms.push(cur.trim());
  return terms;
}

function approxEq(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

/* ------------------------------------------------------------------ */
/* Chain parsing                                                      */
/* ------------------------------------------------------------------ */

const FUNCTION_NAMES = ["asin", "acos", "atan", "sin", "cos", "tan", "sqrt", "log", "ln", "exp", "abs", "theta", "alpha", "beta", "pi"];

/** Most likely unknown variable of an equation (function names excluded). */
export function detectVariableInEquation(equation: string): string | null {
  let cleaned = equation;
  for (const fn of FUNCTION_NAMES) {
    cleaned = cleaned.replace(new RegExp(`\\b${fn}\\b`, "g"), " ");
  }
  const letters = cleaned.match(/[a-zA-Z]/g) ?? [];
  if (!letters.length) return null;
  const counts = new Map<string, number>();
  for (const c of letters) counts.set(c, (counts.get(c) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = -1;
  for (const c of letters) {
    const n = counts.get(c) ?? 0;
    if (n > bestCount) {
      best = c;
      bestCount = n;
    }
  }
  return best;
}

function equationFromSegment(segment: string, source: EquationStep["source"]): EquationStep | null {
  let seg = segment.trim();
  seg = seg.replace(/^\s*(step\s*)?\d+\s*[.)]\s*/i, "");
  const eqCount = (seg.match(/=/g) ?? []).length;
  if (eqCount !== 1) return null;
  const [l, r] = seg.split("=");
  let lhs = cleanExpr(l);
  const rhs = cleanExpr(r).replace(/\.\s*$/, "");
  if (!lhs || !rhs) return null;
  // Strip a leading label like "Answer:" accidentally attached to the lhs.
  if (lhs.includes(":")) lhs = cleanExpr(lhs.split(":").pop() ?? lhs);
  if (!lhs) return null;
  return { lhs, rhs, raw: `${lhs} = ${rhs}`, source };
}

/** Extract the ordered chain of single-'=' equation steps from free text. */
export function parseEquationChain(text: string, source: EquationStep["source"] = "note"): EquationStep[] {
  const steps: EquationStep[] = [];
  for (let line of text.split(/\n|⇒|→|=>/)) {
    line = line.trim();
    if (!line) continue;
    // Segments joined by ";" where both sides carry an equation.
    const parts = line.split(";").map((p) => p.trim()).filter(Boolean);
    const segments = parts.length > 1 && parts.every((p) => p.includes("=")) ? parts : [line];
    for (const seg of segments) {
      const step = equationFromSegment(seg, source);
      if (step) steps.push(step);
    }
  }
  return steps;
}

/** Last `x = v` (incl. fractions) claimed in a text, or null. */
export function extractFinalAnswer(text: string, variable: string): number | null {
  const re = new RegExp(`${variable}\\s*=\\s*(-?\\d+(?:\\.\\d+)?(?:/\\d+(?:\\.\\d+)?)?)`, "g");
  let last: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) last = m[1];
  if (last == null) return null;
  return ratStrToNumber(last);
}

/** All `x = v` values claimed in one step text (e.g. "x = 2 or x = -3"). */
export function extractClaimedRoots(stepText: string, variable: string): number[] {
  const re = new RegExp(`${variable}\\s*=\\s*(-?\\d+(?:\\.\\d+)?(?:/\\d+(?:\\.\\d+)?)?)`, "g");
  const out: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(stepText)) !== null) out.push(ratStrToNumber(m[1]));
  return out;
}

/* ------------------------------------------------------------------ */
/* Engine-backed step equivalence                                     */
/* ------------------------------------------------------------------ */

async function residualAt(engine: MathEngine, step: EquationStep, variable: string, x: number): Promise<number | null> {
  const scope = { [variable]: x };
  const [a, b] = await Promise.all([
    engine.call("evaluate", step.lhs, scope),
    engine.call("evaluate", step.rhs, scope),
  ]);
  if (!a.ok || !b.ok || a.value == null || b.value == null) return null;
  return a.value - b.value;
}

type EquivalenceOutcome = { valid: boolean; counterexample: Counterexample | null };

async function equivalentByRatio(
  engine: MathEngine,
  prev: EquationStep,
  next: EquationStep,
  variable: string,
): Promise<EquivalenceOutcome> {
  const samples: { x: number; prev: number; next: number }[] = [];
  for (const x of SAMPLE_POINTS) {
    const [p, n] = await Promise.all([residualAt(engine, prev, variable, x), residualAt(engine, next, variable, x)]);
    if (p == null || n == null) continue;
    samples.push({ x, prev: p, next: n });
  }
  // A sample where exactly one residual vanishes separates the root sets.
  for (const s of samples) {
    const prevZero = Math.abs(s.prev) < 1e-9;
    const nextZero = Math.abs(s.next) < 1e-9;
    if (prevZero !== nextZero) {
      return { valid: false, counterexample: { variable, value: s.x, prevResidual: s.prev, residual: s.next } };
    }
  }
  const usable = samples.filter((s) => Math.abs(s.prev) > 1e-9);
  if (!usable.length) {
    // Both residuals vanish at every sample: equivalent (both identities here).
    return { valid: samples.length > 0, counterexample: null };
  }
  const ratios = usable.map((s) => s.next / s.prev);
  const median = [...ratios].sort((a, b) => a - b)[Math.floor(ratios.length / 2)];
  if (median === 0) {
    const s = usable[0];
    return { valid: false, counterexample: { variable, value: s.x, prevResidual: s.prev, residual: s.next } };
  }
  for (let i = 0; i < usable.length; i++) {
    if (!approxEq(ratios[i], median)) {
      const s = usable[i];
      return { valid: false, counterexample: { variable, value: s.x, prevResidual: s.prev, residual: s.next } };
    }
  }
  return { valid: true, counterexample: null };
}

async function equivalentByRoots(
  engine: MathEngine,
  prev: EquationStep,
  next: EquationStep,
  variable: string,
): Promise<boolean> {
  const [a, b] = await Promise.all([
    engine.call("solve", prev.raw, variable),
    engine.call("solve", next.raw, variable),
  ]);
  if (a.kind !== "roots" || b.kind !== "roots") return false;
  const av = a.roots.map((r) => r.value).sort((x, y) => x - y);
  const bv = b.roots.map((r) => r.value).sort((x, y) => x - y);
  return av.length === bv.length && av.every((v, i) => Math.abs(v - bv[i]) <= 1e-9 * Math.max(1, Math.abs(v)));
}

async function stepsEquivalent(
  engine: MathEngine,
  prev: EquationStep,
  next: EquationStep,
  variable: string,
): Promise<EquivalenceOutcome> {
  const byRatio = await equivalentByRatio(engine, prev, next, variable);
  if (byRatio.valid) return byRatio;
  if (await equivalentByRoots(engine, prev, next, variable)) return { valid: true, counterexample: null };
  return byRatio;
}

/* ------------------------------------------------------------------ */
/* Mistake classification                                             */
/* ------------------------------------------------------------------ */

async function diffPolyCoeffs(
  engine: MathEngine,
  step: EquationStep,
  variable: string,
): Promise<number[] | null> {
  const r = await engine.call("parsePoly", `${step.lhs}-(${step.rhs})`, variable);
  if (!r.ok || !r.coeffs) return null;
  return r.coeffs.map(ratStrToNumber);
}

async function sidePolyCoeffs(engine: MathEngine, expr: string, variable: string): Promise<number[] | null> {
  const r = await engine.call("parsePoly", expr, variable);
  return r.ok && r.coeffs ? r.coeffs.map(ratStrToNumber) : null;
}

function padCoeffs(a: number[], b: number[]): [number[], number[]] {
  const len = Math.max(a.length, b.length);
  const pa = [...a];
  const pb: number[] = [];
  while (pa.length < len) pa.push(0);
  for (let i = 0; i < len; i++) pb.push(b[i] ?? 0);
  return [pa, pb];
}

function coeffsApproxEq(a: number[], b: number[]): boolean {
  const [pa, pb] = padCoeffs(a, b);
  return pa.every((v, i) => approxEq(v, pb[i]));
}

/** Naive (wrong) distributions of `coef*(inner)` terms, as replacement strings. */
function naiveDistributionCandidates(expr: string): string[] {
  const terms = splitTopLevel(expr);
  const out: string[] = [];
  const build = (mode: "first-only" | "flip-rest") => {
    const mapped = terms.map((term) => {
      const m = term.match(/^([+-]?)\s*(\d+(?:\.\d+)?)\s*\*\s*\((.+)\)$/);
      if (!m) return term;
      const [, sign, coef, inner] = m;
      const innerTerms = splitTopLevel(inner);
      if (innerTerms.length < 2) return term;
      const first = `${sign}${coef}*(${innerTerms[0]})`;
      const rest = innerTerms
        .slice(1)
        .map((t) => {
          if (mode === "first-only") return t;
          return t.startsWith("-") ? `+${t.slice(1).trim()}` : `-${t.slice(1).trim()}`;
        })
        .join(" ");
      return `${first} ${rest}`;
    });
    return mapped.join(" ");
  };
  out.push(build("first-only"), build("flip-rest"));
  return out;
}

async function classifyMistake(
  engine: MathEngine,
  prev: EquationStep,
  next: EquationStep,
  variable: string,
): Promise<{ kind: MistakeKind; explanation: string }> {
  const [P, Q] = await Promise.all([
    diffPolyCoeffs(engine, prev, variable),
    diffPolyCoeffs(engine, next, variable),
  ]);

  // Distribution: does the wrong step equal a naive expansion of the prev side?
  if (P && Q) {
    for (const sideIdx of [0, 1] as const) {
      const prevSide = sideIdx === 0 ? prev.lhs : prev.rhs;
      if (!prevSide.includes("(")) continue;
      for (const candSide of naiveDistributionCandidates(prevSide)) {
        const candStep: EquationStep =
          sideIdx === 0
            ? { lhs: candSide, rhs: prev.rhs, raw: `${candSide} = ${prev.rhs}`, source: prev.source }
            : { lhs: prev.lhs, rhs: candSide, raw: `${prev.lhs} = ${candSide}`, source: prev.source };
        const cand = await diffPolyCoeffs(engine, candStep, variable);
        if (cand && coeffsApproxEq(cand, Q)) {
          const expanded = await engine.call("expand", prevSide, variable);
          const correctText = expanded.ok && expanded.result ? expanded.result : prevSide;
          return {
            kind: "distribution",
            explanation: `The bracket was expanded incorrectly (only part multiplied through). Correct expansion of “${prevSide}” is “${correctText}”.`,
          };
        }
      }
    }
  }

  if (!P || !Q) {
    return { kind: "other", explanation: "This step does not follow equivalently from the previous one." };
  }

  const [pa, qa] = padCoeffs(P, Q);
  // Scale k from the highest degree present in prev.
  let k: number | null = null;
  for (let d = pa.length - 1; d >= 0; d--) {
    if (Math.abs(pa[d]) > 1e-12) {
      k = qa[d] / pa[d];
      break;
    }
  }
  if (k == null || !Number.isFinite(k)) {
    return { kind: "other", explanation: "This step does not follow equivalently from the previous one." };
  }
  const scaled = pa.map((v) => k * v);
  const mismatches: number[] = [];
  for (let d = 0; d < pa.length; d++) {
    if (!approxEq(qa[d], scaled[d])) mismatches.push(d);
  }

  if (mismatches.length === 1) {
    const d0 = mismatches[0];
    // Single coefficient negated relative to the scaled prev: sign flip.
    if (Math.abs(scaled[d0]) > 1e-12 && approxEq(qa[d0], -scaled[d0])) {
      return {
        kind: "sign-flip",
        explanation: "A term changed sign as if it had moved across the equals sign without flipping (or vice versa).",
      };
    }
    // Constant moved across '=' without flipping: Q0 - k*P0 = -2*(moved constant).
    if (d0 === 0) {
      const [lhsC, rhsC] = await Promise.all([
        sidePolyCoeffs(engine, prev.lhs, variable),
        sidePolyCoeffs(engine, prev.rhs, variable),
      ]);
      const consts = [lhsC?.[0] ?? 0, rhsC?.[0] ?? 0].filter((c) => Math.abs(c) > 1e-12);
      const delta = qa[0] - scaled[0];
      if (consts.some((c) => approxEq(delta, -2 * c))) {
        return {
          kind: "sign-flip",
          explanation: "A constant changed sides without flipping its sign.",
        };
      }
    }
    if (Math.abs(qa[d0]) <= 1e-12 && Math.abs(scaled[d0]) > 1e-12) {
      return { kind: "dropped-term", explanation: "A term was dropped between these two steps." };
    }
    if (d0 === 0) {
      return {
        kind: "arithmetic",
        explanation: "The algebraic structure is right but the constant arithmetic is off.",
      };
    }
  }

  return { kind: "other", explanation: "This step does not follow equivalently from the previous one." };
}

/* ------------------------------------------------------------------ */
/* Chain checking                                                     */
/* ------------------------------------------------------------------ */

export async function checkEquationChain(
  chain: EquationStep[],
  variable: string,
  engine: MathEngine = mathEngine,
): Promise<ChainCheck> {
  const valid: boolean[] = chain.map(() => true);
  const stepChecks: StepCheck[] = [];
  let firstWrongIndex: number | null = null;
  let stopIndex = chain.length - 1;
  for (let i = 1; i < chain.length; i++) {
    const outcome = await stepsEquivalent(engine, chain[i - 1], chain[i], variable);
    if (outcome.valid) {
      stepChecks.push({ index: i, valid: true });
      continue;
    }
    valid[i] = false;
    if (firstWrongIndex == null) {
      firstWrongIndex = i;
      stopIndex = i - 1;
      const { kind, explanation } = await classifyMistake(engine, chain[i - 1], chain[i], variable);
      stepChecks.push({ index: i, valid: false, mistake: kind, explanation, counterexample: outcome.counterexample ?? undefined });
    } else {
      stepChecks.push({ index: i, valid: false, counterexample: outcome.counterexample ?? undefined });
    }
  }
  return { variable, valid, firstWrongIndex, stopIndex, stepChecks };
}

/* ------------------------------------------------------------------ */
/* Canonical engine steps                                             */
/* ------------------------------------------------------------------ */

export async function generateEngineSteps(
  equation: string,
  variable: string,
  engine: MathEngine = mathEngine,
): Promise<EngineStepsResult> {
  const step = equationFromSegment(equation, "note");
  const solution: SolveResult = await engine.call("solve", equation, variable);
  const rawSteps: CanonicalStep[] = [];
  const evidence: string[] = [];
  if (!step) {
    return { steps: [], solution, finalVerified: false, evidence: ["Not a single equation."] };
  }

  const [lhsPoly, rhsPoly] = await Promise.all([
    sidePolyCoeffs(engine, step.lhs, variable),
    sidePolyCoeffs(engine, step.rhs, variable),
  ]);

  if (lhsPoly && rhsPoly) {
    const [lExp, rExp] = await Promise.all([
      engine.call("expand", step.lhs, variable),
      engine.call("expand", step.rhs, variable),
    ]);
    const expPlainL = lExp.ok && lExp.result ? lExp.result : step.lhs;
    const expPlainR = rExp.ok && rExp.result ? rExp.result : step.rhs;
    const norm = (s: string) => s.replace(/\s+/g, "");
    if (norm(expPlainL) !== norm(step.lhs) || norm(expPlainR) !== norm(step.rhs)) {
      const latexL = lExp.ok && lExp.latex ? lExp.latex : latexifyPlain(expPlainL);
      const latexR = rExp.ok && rExp.latex ? rExp.latex : latexifyPlain(expPlainR);
      rawSteps.push({ plain: `${expPlainL} = ${expPlainR}`, latex: `${latexL} = ${latexR}`, annotation: "Expand brackets." });
    }

    const len = Math.max(lhsPoly.length, rhsPoly.length);
    const diff: number[] = [];
    for (let i = 0; i < len; i++) diff.push((lhsPoly[i] ?? 0) - (rhsPoly[i] ?? 0));
    let deg = -1;
    for (let i = diff.length - 1; i >= 0; i--) {
      if (Math.abs(diff[i]) > 1e-12) { deg = i; break; }
    }

    if (deg === 1) {
      const a = diff[1];
      const b = diff[0];
      const plain = `${a === 1 ? variable : a === -1 ? `-${variable}` : `${fmtNum(a)}${variable}`} = ${fmtNum(-b)}`;
      rawSteps.push({
        plain,
        latex: latexifyPlain(plain),
        annotation: "Move constants to one side and collect like terms.",
      });
    } else if (deg >= 2) {
      const plain = `${fmtPolyPlain(diff, variable)} = 0`;
      rawSteps.push({
        plain,
        latex: latexifyPlain(plain),
        annotation: "Write the equation in standard form (polynomial = 0).",
      });
    }
  }

  // Solution steps + exact verification.
  let finalVerified = false;
  if (solution.kind === "roots") {
    for (const root of solution.roots) {
      const val = root.exact ?? fmtNum(root.value);
      rawSteps.push({
        plain: `${variable} = ${val}`,
        latex: `${variable} = ${latexifyPlain(val)}`,
        annotation: "Solution (verified by substitution).",
      });
    }
    const checks = await Promise.all(
      solution.roots.map((r) => engine.call("verifySolution", step.raw, variable, r.value)),
    );
    finalVerified = checks.every((c) => c.ok);
    evidence.push(
      finalVerified
        ? `Every root substituted back into “${step.raw}” balances (offline CAS).`
        : "Substitution check FAILED for at least one claimed root — not reporting VERIFIED.",
    );
  } else if (solution.kind === "identity") {
    rawSteps.push({ plain: "0 = 0", latex: "0 = 0", annotation: "Both sides simplify to the same expression — every value of the variable works." });
    const [c0, c1] = await Promise.all([
      engine.call("verifySolution", step.raw, variable, 0),
      engine.call("verifySolution", step.raw, variable, 1),
    ]);
    finalVerified = c0.ok && c1.ok;
    evidence.push("Exact polynomial reduction: both sides are identical (identity).");
  } else if (solution.kind === "no-solution") {
    rawSteps.push({ plain: "0 = nonzero", latex: "0 \\ne 0", annotation: "Collecting terms leaves a contradiction — no value works." });
    finalVerified = true;
    evidence.push("Exact polynomial reduction leaves a nonzero constant (no solution).");
  } else if (solution.kind === "no-real-roots") {
    rawSteps.push({ plain: "no real solutions", latex: "\\text{no real solutions}", annotation: "The discriminant is negative — no real solutions." });
    finalVerified = true;
    evidence.push("Exact discriminant < 0 (offline CAS) — no real roots.");
  } else {
    evidence.push(`Engine cannot solve this form yet (${solution.error}).`);
  }

  // Drop consecutive duplicates and any step identical to the original.
  const seen = new Set<string>([step.raw.replace(/\s+/g, "")]);
  const steps: CanonicalStep[] = [];
  for (const s of rawSteps) {
    const key = s.plain.replace(/\s+/g, "");
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push(s);
  }
  return { steps, solution, finalVerified, evidence };
}

/* ------------------------------------------------------------------ */
/* Full flow: check user chain + canonical continuation               */
/* ------------------------------------------------------------------ */

export async function continueSolution(
  chain: EquationStep[],
  engine: MathEngine = mathEngine,
): Promise<SolveFlowResult> {
  const first = chain[0];
  const variable = (first && detectVariableInEquation(first.raw)) || "x";
  const check = await checkEquationChain(chain, variable, engine);
  const canonical = await generateEngineSteps(first.raw, variable, engine);

  // Continuation = canonical steps the user has not already written (in the
  // valid prefix of their chain). Matching is SYNTACTIC (normalized string,
  // either side order): every correct step is equivalent to the original by
  // design, so equivalence-based matching would drop the whole solution.
  const normKey = (s: string) => s.replace(/\s+/g, "");
  const doneKeys = new Set<string>();
  for (const userStep of chain.slice(0, check.stopIndex + 1)) {
    doneKeys.add(normKey(userStep.raw));
    doneKeys.add(normKey(`${userStep.rhs}=${userStep.lhs}`));
  }
  const continuationSteps: CanonicalStep[] = [];
  for (const cs of canonical.steps) {
    const csStep = equationFromSegment(cs.plain, "note");
    const key = normKey(cs.plain);
    const revKey = csStep ? normKey(`${csStep.rhs}=${csStep.lhs}`) : null;
    if (doneKeys.has(key) || (revKey != null && doneKeys.has(revKey))) continue;
    continuationSteps.push(cs);
  }

  const evidence = [...canonical.evidence];
  if (check.firstWrongIndex != null) {
    const wrong = check.stepChecks.find((s) => s.index === check.firstWrongIndex);
    evidence.push(
      `First wrong step is step ${check.firstWrongIndex + 1} (${wrong?.mistake ?? "other"}): ${wrong?.explanation ?? ""}`.trim(),
    );
  }

  return {
    variable,
    chain,
    check,
    canonical,
    continuationSteps,
    nextStep: continuationSteps[0] ?? null,
    evidence,
  };
}

/* ------------------------------------------------------------------ */
/* Draft repair loop (model drafts checked by the engine, ≤3)         */
/* ------------------------------------------------------------------ */

export type VerifyDraftArgs = {
  equation: string;
  variable?: string;
  draftText: string;
  llm?: (prompt: string) => Promise<string>;
  engine?: MathEngine;
  maxRepairs?: number;
};

function counterexampleText(ce: Counterexample | null, variable: string): string {
  if (!ce) return "no single numeric counterexample was isolated";
  const fmt = (n: number | null) => (n == null ? "undefined" : fmtNum(n));
  return `at ${variable} = ${fmtNum(ce.value)} the previous equation's sides differ by ${fmt(ce.prevResidual)} but the new step's sides differ by ${fmt(ce.residual)}`;
}

export async function verifyDraftSolution(args: VerifyDraftArgs): Promise<DraftVerification> {
  const engine = args.engine ?? mathEngine;
  const maxRepairs = args.maxRepairs ?? 3;
  const original = equationFromSegment(args.equation, "draft");
  if (!original) {
    return {
      valid: false,
      repairs: 0,
      steps: [],
      claimedRoots: [],
      finalVerified: false,
      firstWrongIndex: null,
      counterexample: null,
      evidence: ["Original problem is not a single equation."],
    };
  }
  const variable = args.variable ?? detectVariableInEquation(original.raw) ?? "x";
  let draftText = args.draftText;
  let repairs = 0;

  for (;;) {
    const draftSteps = parseEquationChain(draftText, "draft");
    const chain = [original, ...draftSteps];
    const check = await checkEquationChain(chain, variable, engine);
    const lastStepText = draftSteps.length ? draftSteps[draftSteps.length - 1].raw : "";
    const claimedRoots = extractClaimedRoots(lastStepText, variable);
    const stepsOk = check.firstWrongIndex == null && draftSteps.length > 0;

    let finalVerified = false;
    if (claimedRoots.length) {
      const checks = await Promise.all(claimedRoots.map((v) => engine.call("verifySolution", original.raw, variable, v)));
      finalVerified = checks.every((c) => c.ok);
    }

    if (stepsOk && finalVerified) {
      return {
        valid: true,
        repairs,
        steps: draftSteps.map((s) => s.raw),
        claimedRoots,
        finalVerified: true,
        firstWrongIndex: null,
        counterexample: null,
        evidence: [`All ${draftSteps.length} draft step(s) are equivalent to the previous one; claimed answer(s) ${claimedRoots.map(fmtNum).join(", ")} verified by substitution.`],
      };
    }

    const wrongCheck = check.stepChecks.find((s) => s.index === check.firstWrongIndex);
    const counterexample = wrongCheck?.counterexample ?? null;
    const reason = !stepsOk
      ? wrongCheck
        ? `step ${wrongCheck.index} is not equivalent to the previous one (${wrongCheck.mistake ?? "other"})`
        : "the draft contains no usable equation steps"
      : "the final claimed answer does not satisfy the original equation by substitution";

    if (!args.llm || repairs >= maxRepairs) {
      return {
        valid: false,
        repairs,
        steps: draftSteps.map((s) => s.raw),
        claimedRoots,
        finalVerified,
        firstWrongIndex: check.firstWrongIndex,
        counterexample,
        evidence: [
          `Draft rejected: ${reason}. Counterexample: ${counterexampleText(counterexample, variable)}.` +
            (args.llm ? ` (gave up after ${repairs} repair(s))` : " (no model available to repair)"),
        ],
      };
    }

    repairs += 1;
    const prevStep = check.firstWrongIndex != null ? chain[check.firstWrongIndex - 1] : original;
    const badStep = check.firstWrongIndex != null ? chain[check.firstWrongIndex] : null;
    const [lExp, rExp] = await Promise.all([
      engine.call("expand", prevStep.lhs, variable),
      engine.call("expand", prevStep.rhs, variable),
    ]);
    const correctPrev = `${lExp.ok && lExp.result ? lExp.result : prevStep.lhs} = ${rExp.ok && rExp.result ? rExp.result : prevStep.rhs}`;
    const prompt =
      `The worked solution below is wrong. ${reason[0].toUpperCase()}${reason.slice(1)} — specifically ${counterexampleText(counterexample, variable)}. ` +
      `The previous correct equation is "${prevStep.raw}" (expanding it gives "${correctPrev}").` +
      (badStep ? ` The wrong step was "${badStep.raw}".` : "") +
      `\nRewrite the ENTIRE solution starting from the original equation "${original.raw}" as one equation per line, ` +
      `every step equivalent to the previous one, ending with a line "${variable} = <value>". Output only the equations, one per line.\n\nWrong attempt:\n${draftText}`;
    try {
      draftText = await args.llm(prompt);
    } catch {
      return {
        valid: false,
        repairs,
        steps: draftSteps.map((s) => s.raw),
        claimedRoots,
        finalVerified,
        firstWrongIndex: check.firstWrongIndex,
        counterexample,
        evidence: [`Draft rejected: ${reason}. Repair attempt ${repairs} failed (model error).`],
      };
    }
  }
}

/* ------------------------------------------------------------------ */
/* Self-consistency over VERIFIED answers only                        */
/* ------------------------------------------------------------------ */

export async function selfConsistency(args: {
  equation: string;
  variable?: string;
  drafts: string[];
  engine?: MathEngine;
}): Promise<SelfConsistencyResult> {
  const engine = args.engine ?? mathEngine;
  const original = equationFromSegment(args.equation, "draft");
  const variable = args.variable ?? (original ? detectVariableInEquation(original.raw) : null) ?? "x";
  const perDraft: SelfConsistencyResult["perDraft"] = [];
  const counts = new Map<string, { value: number; count: number }>();
  for (const draft of args.drafts) {
    const claimed = extractFinalAnswer(draft, variable);
    let verified = false;
    if (claimed != null && original) {
      const check = await engine.call("verifySolution", original.raw, variable, claimed);
      verified = check.ok;
    }
    perDraft.push({ claimed, verified });
    if (verified && claimed != null) {
      const key = fmtNum(claimed);
      const prev = counts.get(key);
      counts.set(key, { value: claimed, count: (prev?.count ?? 0) + 1 });
    }
  }
  const entries = [...counts.values()].sort((a, b) => b.count - a.count);
  const top = entries[0];
  const tied = entries.length > 1 && entries[1].count === top.count;
  return {
    perDraft,
    verifiedCount: perDraft.filter((d) => d.verified).length,
    majority: top && !tied ? top : null,
    disagreements: entries.map((e) => e.value),
  };
}
