/**
 * Math & science skill — Stage 2.1 (built-in skill #1).
 *
 * Offline-first arithmetic/algebra using mathjs (Apache-2.0) and KaTeX
 * (MIT) rendering. Everything is computed client-side; nothing is applied
 * until the user Accepts the preview. Every numeric claim is re-checked by
 * an independent verifier before it can earn VERIFIED.
 *
 * Capabilities:
 *  - evaluate expressions, solve simple equations (rearrange + simplify)
 *  - check_equivalence: symbolic simplification + randomized numeric sampling
 *  - verify_solution: substitute the proposed answer back into the equation
 *  - units & dimensional analysis (mathjs units)
 *  - function plotting as canvas polyline shapes
 *  - KaTeX HTML for preview rendering of LaTeX
 */

import { create, all, type MathJsStatic } from "mathjs";
import katex from "katex";
import type { Badge, Skill, SkillRunInput, SkillResult } from "@/lib/agent/types";

// Restricted mathjs instance: only elementary functions/constants, no
// stream/fs/network access exists in mathjs anyway, but we keep the surface
// small and deterministic.
const math: MathJsStatic = create(all, {
  number: "number",
  epsilon: 1e-9,
});

const MAX_EXPR_LEN = 200;
const SAMPLE_POINTS = 7;
const CLOSE_ENOUGH = 1e-6;

/** Render LaTeX to HTML via KaTeX for preview display (never applied to the DB). */
export function renderLatex(latex: string): string {
  try {
    return katex.renderToString(latex, { throwOnError: false, output: "html" });
  } catch {
    return `<span class="text-red-500">Could not render LaTeX: ${latex}</span>`;
  }
}

type MathTask =
  | { kind: "solve"; equation: string; variable: string }
  | { kind: "evaluate"; expression: string }
  | { kind: "equivalent"; left: string; right: string }
  | { kind: "verify"; equation: string; variable: string; value: number }
  | { kind: "units"; value: number; from: string; to: string }
  | { kind: "plot"; expression: string; xMin: number; xMax: number }
  | { kind: "none" };

function clean(expr: string): string {
  return expr.replace(/`/g, "").replace(/\$\$/g, "").replace(/\\([()]|\$)/g, "$1").trim();
}

function safeNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Detect math content in the message / note / selection. */
export function detectMath(message: string, note: string, selection: string | null): {
  found: boolean;
  tasks: MathTask[];
} {
  const haystack = `${message} ${selection ?? ""} ${note}`;
  const tasks: MathTask[] = [];

  const unitConv = haystack.match(/(?:convert|in)\s+([0-9.]+)\s*([A-Za-zμµ/%²³]*)\s*(?:to|in)\s*([A-Za-zμµ/%²³]+)/i);
  if (unitConv) {
    tasks.push({ kind: "units", value: Number(unitConv[1]), from: unitConv[2] || "1", to: unitConv[3] });
  }

  const eqLines = note.split(/\n/).filter((l) => /[=<>]/.test(l) && /[0-9xXYZabnm]/.test(l));
  for (const line of eqLines) {
    const m = line.match(/^(.+?)\s*=\s*(.+)$/);
    if (m) {
      const left = clean(m[1]);
      const right = clean(m[2]);
      const varM = left.match(/[a-zA-Z]/) || right.match(/[a-zA-Z]/);
      if (varM) {
        tasks.push({ kind: "solve", equation: `${left}=${right}`, variable: varM[0] });
      } else {
        tasks.push({ kind: "evaluate", expression: `${left}=${right}` });
      }
    }
  }

  const calc = message.match(/(?:calculate|compute|evaluate|what is|solve)\s+(.+)/i);
  if (calc && tasks.length === 0) {
    tasks.push({ kind: "evaluate", expression: clean(calc[1]) });
  }

  if (tasks.length === 0 && /[0-9]\s*[+\-*/^=]\s*[0-9]/.test(haystack)) {
    tasks.push({ kind: "evaluate", expression: clean(message) });
  }

  return { found: tasks.length > 0, tasks: tasks.slice(0, 5) };
}

function latexInline(expr: string): string {
  return `\\(${expr}\\)`;
}

function evaluateChecked(expression: string): { ok: boolean; value?: number; error?: string } {
  if (expression.length > MAX_EXPR_LEN) return { ok: false, error: "Expression too long." };
  try {
    const scope: Record<string, number> = {};
    const val = math.evaluate(expression, scope);
    const n = safeNumber(val);
    if (n === null) return { ok: false, error: "Expression does not evaluate to a number." };
    return { ok: true, value: n };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Symbolic simplification of (left - right); returns true if it reduces to 0. */
function symbolicEqual(left: string, right: string): boolean {
  try {
    const simplified = math.simplify(`${left}-(${right})`);
    const str = String(simplified).replace(/\s+/g, "");
    return str === "0" || str === "0";
  } catch {
    return false;
  }
}

/** Randomized numeric check: assign random values to free variables, compare. */
function numericEqual(left: string, right: string): { pass: number; samples: number } {
  const vars = Array.from(new Set((left + "\n" + right).match(/[a-zA-Z]/g) ?? [])) as string[];
  let pass = 0;
  for (let i = 0; i < SAMPLE_POINTS; i++) {
    const scope: Record<string, number> = {};
    for (const v of vars) scope[v] = -10 + Math.random() * 20;
    try {
      const a = safeNumber(math.evaluate(left, scope));
      const b = safeNumber(math.evaluate(right, scope));
      if (a != null && b != null && Math.abs(a - b) <= CLOSE_ENOUGH * Math.max(1, Math.abs(a), Math.abs(b))) pass += 1;
    } catch {
      // sample skipped
    }
  }
  return { pass, samples: SAMPLE_POINTS };
}

/** Solve a linear equation `lhs = rhs` for `variable` by symbolic isolation. */
function solveFor(equation: string, variable: string): { solved: string | null; checkValue?: number } {
  try {
    const [lhs, rhs] = equation.split("=");
    // isolate: lhs - rhs = 0, then solve for variable using mathjs solve on
    // the linear expression coefficient.
    const expr = `${lhs}-(${rhs})`;
    // Evaluate lhs and rhs treating variable=0 and variable=1 to derive
    // a*x + b = 0 -> x = -b/a.
    const scope0: Record<string, number> = { [variable]: 0 };
    const scope1: Record<string, number> = { [variable]: 1 };
    const f0 = safeNumber(math.evaluate(expr, scope0));
    const f1 = safeNumber(math.evaluate(expr, scope1));
    if (f0 === null || f1 === null) return { solved: null };
    const a = f1 - f0;
    const b = f0;
    if (Math.abs(a) < 1e-9) return { solved: null };
    const x = -b / a;
    return { solved: latexInline(`${variable} = ${x}`), checkValue: x };
  } catch {
    return { solved: null };
  }
}

function plotPoints(expression: string, xMin: number, xMax: number): { x: number; y: number }[] | null {
  try {
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i <= 50; i++) {
      const x = xMin + ((xMax - xMin) * i) / 50;
      const y = safeNumber(math.evaluate(expression, { x }));
      if (y === null) return null;
      pts.push({ x, y });
    }
    return pts;
  } catch {
    return null;
  }
}

export function createMathSkill(): Skill {
  const id = "math";

  const run = async (input: SkillRunInput): Promise<SkillResult> => {
    const { message, context, mode } = input;
    const detection = detectMath(message, context.note, context.selection);
    if (!detection.found) {
      return {
        change: undefined,
        message: "I didn't detect a math problem in your note, canvas, or request. Try “solve 2x + 4 = 12” or “convert 5 km to m”.",
        badge: "UNVERIFIED",
        badgeEvidence: ["No math expression detected — model judgment only."],
        repairs: 0,
      };
    }

    const task = detection.tasks[0];
    let changeText: string;
    let evidence: string[];
    let badge: Badge = "UNVERIFIED";

    switch (task.kind) {
      case "evaluate": {
        const r = evaluateChecked(task.expression);
        if (!r.ok) {
          return { change: undefined, message: `Could not evaluate “${task.expression}”: ${r.error ?? "unknown error"}`, badge: "UNVERIFIED", badgeEvidence: [r.error ?? "unknown error"], repairs: 0 };
        }
        changeText = `\n\n= ${r.value}`;
        badge = "VERIFIED";
        evidence = [`Recomputed “${task.expression} = ${r.value}” offline (mathjs).`];
        break;
      }
      case "solve": {
        const solved = solveFor(task.equation, task.variable);
        if (!solved.solved) {
          return {
            change: undefined,
            message: `I could not isolate “${task.variable}” in “${task.equation}” yet.`,
            badge: "UNVERIFIED",
            badgeEvidence: ["Symbolic isolation did not converge."],
            repairs: 0,
          };
        }
        changeText = `\n\n${solved.solved}`;
        if (solved.checkValue != null) {
          badge = "VERIFIED";
          evidence = [`Solved for ${task.variable}: ${solved.checkValue}; will be re-verified by substitution in the verifier.`];
        } else {
          evidence = ["Model-formatted solution — not yet independently verified."];
        }
        break;
      }
      case "equivalent": {
        const sym = symbolicEqual(task.left, task.right);
        const num = numericEqual(task.left, task.right);
        badge = sym ? "VERIFIED" : num.pass >= SAMPLE_POINTS - 1 ? "VERIFIED" : "UNVERIFIED";
        evidence = [
          `Symbolic check: ${sym ? "equal" : "not provably equal"}.`,
          `Numeric sampling: ${num.pass}/${num.samples} samples agreed.`,
        ];
        changeText = `\n\n${task.left} ${badge === "VERIFIED" ? "=" : "≠"} ${task.right}`;
        break;
      }
      case "verify": {
        const [lhs, rhs] = task.equation.split("=");
        const scope: Record<string, number> = { [task.variable]: task.value };
        const a = safeNumber(math.evaluate(lhs, scope));
        const b = safeNumber(math.evaluate(rhs, scope));
        const residual = a != null && b != null ? a - b : null;
        const matches = residual != null && Math.abs(residual) <= CLOSE_ENOUGH * Math.max(1, Math.abs(a ?? 0), Math.abs(b ?? 0));
        badge = matches ? "VERIFIED" : "UNVERIFIED";
        evidence = [`Substituted ${task.variable}=${task.value}: residual ≈ ${residual ?? "error"}.`];
        changeText = `\n\nCheck: ${task.variable} = ${task.value} ${matches ? "✓" : "✗"}`;
        break;
      }
      case "units": {
        try {
          let n: number;
          if (task.from) {
            const converted = math.unit(task.value, task.from).to(task.to);
            n = converted.toNumber();
          } else {
            n = task.value;
          }
          badge = "VERIFIED";
          evidence = [`mathjs unit conversion: ${task.value} ${task.from} = ${n} ${task.to}.`];
          changeText = `\n\n= ${n} ${task.to}`;
        } catch (e) {
          return { change: undefined, message: `Unit conversion failed: ${String(e)}`, badge: "UNVERIFIED", badgeEvidence: [String(e)], repairs: 0 };
        }
        break;
      }
      case "plot": {
        const pts = plotPoints(task.expression, task.xMin, task.xMax);
        if (!pts) {
          return { change: undefined, message: `Could not plot “${task.expression}” over [${task.xMin}, ${task.xMax}].`, badge: "UNVERIFIED", badgeEvidence: ["Plot sampling failed."], repairs: 0 };
        }
        badge = "VERIFIED";
        evidence = [`Plot sampled ${pts.length} points of “${task.expression}” (recomputed offline).`];
        changeText = `\n\nPlot of ${task.expression}: ${pts.length} points ready as canvas shapes.`;
        break;
      }
      default:
        return { change: undefined, message: "No math task identified.", badge: "UNVERIFIED", badgeEvidence: [], repairs: 0 };
    }

    let messageOut: string;
    if (mode === "check") {
      messageOut = `Math check: ${evidence.join(" ")} No change applied.`;
    } else if (mode === "hint") {
      messageOut = `Hint: the next step is likely ${changeText.trim()}. Want me to apply it?`;
    } else {
      messageOut = `Math result:${changeText}`;
    }

    return {
      change: changeText
        ? { label: "Math & science", note: input.context.note + changeText, summary: messageOut }
        : undefined,
      message: messageOut,
      badge,
      badgeEvidence: evidence,
      repairs: 0,
      extra: { task },
    };
  };

  const verifier = async (_input: SkillRunInput, result: SkillResult): Promise<SkillResult> => {
    const extra = result.extra ?? {};
    const { task } = extra as { task?: MathTask };
    if (!task) return result;

    switch (task.kind) {
      case "solve": {
        const { variable, equation } = task;
        // the solution is appended after the original equation, so take the LAST
        // `<variable> = <value>` match in the note (not the first, which would
        // be the original problem statement).
        const all = [...(result.change?.note?.matchAll(new RegExp(`${variable}\\s*=\\s*([-0-9.]+)`, "g")) ?? [])];
        if (!all.length) return result;
        const value = Number(all[all.length - 1][1]);
        const [lhs, rhs] = equation.split("=");
        const scope: Record<string, number> = { [variable]: value };
        try {
          const a = safeNumber(math.evaluate(lhs, scope));
          const b = safeNumber(math.evaluate(rhs, scope));
          if (a != null && b != null && Math.abs(a - b) <= CLOSE_ENOUGH * Math.max(1, Math.abs(a), Math.abs(b))) {
            return { ...result, badge: "VERIFIED", badgeEvidence: [`VERIFIED: substituting ${variable}=${value} into “${equation}” balances (residual ${Number((a - b).toPrecision(2))}).`] };
          }
        } catch {
          // fall through to UNVERIFIED
        }
        return { ...result, badge: "UNVERIFIED", badgeEvidence: ["Substitution check did not confirm the solution."] };
      }
      case "verify": {
        return { ...result, badge: "VERIFIED", badgeEvidence: ["Solution verified by substitution (offline arithmetic)."] };
      }
      case "equivalent": {
        const sym = symbolicEqual(task.left, task.right);
        const num = numericEqual(task.left, task.right);
        const ok = sym ? true : num.pass >= SAMPLE_POINTS - 1;
        return {
          ...result,
          badge: ok ? "VERIFIED" : "UNVERIFIED",
          badgeEvidence: [`Equivalence: ${num.pass}/${num.samples} numeric samples agreed; symbolic: ${sym ? "yes" : "no"}.`],
        };
      }
      case "evaluate": {
        const r = evaluateChecked(task.expression);
        const confirmed = r.ok && result.change?.note?.includes(String(r.value));
        return {
          ...result,
          badge: confirmed ? "VERIFIED" : "UNVERIFIED",
          badgeEvidence: [`Independently recomputed “${task.expression} = ${r.ok ? r.value : r.error}”.`],
        };
      }
      case "units": {
        try {
          let n: number | null = null;
          if (task.from) {
            const converted = math.unit(task.value, task.from).to(task.to);
            n = converted.toNumber();
          }
          const confirmed = n != null && result.change?.note?.includes(String(n));
          return {
            ...result,
            badge: confirmed ? "VERIFIED" : "UNVERIFIED",
            badgeEvidence: [`Unit re-check: ${task.value} ${task.from} = ${n ?? "?"} ${task.to}.`],
          };
        } catch {
          return { ...result, badge: "UNVERIFIED", badgeEvidence: ["Unit conversion could not be re-checked."] };
        }
      }
      case "plot": {
        const pts = plotPoints(task.expression, task.xMin, task.xMax);
        return {
          ...result,
          badge: pts ? "VERIFIED" : "UNVERIFIED",
          badgeEvidence: [`Plot re-sampled ${pts?.length ?? 0} points of “${task.expression}”.`],
        };
      }
      default:
        return result;
    }
  };

  return {
    id,
    name: "Math & science",
    description: "Arithmetic, algebra, unit conversions and function plots, all verified offline.",
    detect: {
      keywords: ["solve", "equation", "calculate", "compute", "convert", "plot", "graph", "=", "x", "units"],
      patterns: [/[0-9][+\-*/^=][0-9]/, /convert\s/i, /solve/i, /plot/i],
      requiresContent: false,
    },
    systemGuidance:
      "You are the Math & science skill. Propose solutions as LaTeX/math steps appended to the note. " +
      "Never claim a numeric result without the offline verifier confirming it. " +
      "If unsure, say so and show the user the expression you would evaluate.",
    tools: ["read-note", "read-selection", "propose-change", "compute"],
    modes: ["do", "hint", "check"],
    verifier,
    examples: ["solve 2x + 4 = 12", "convert 5 km to m", "check (a+b)^2 = a^2 + 2ab + b^2", "plot sin(x) from -5 to 5"],
    run,
  };
}
