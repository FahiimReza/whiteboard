/**
 * Math & science skill — thin adapter over the CAS engine (AI Co-Pilot v2
 * Stage 5; helpers moved out of this file into copilot/mathCore.ts, reached
 * via copilot/mathEngine.ts — Worker in the app, in-process in tests).
 *
 * Two paths:
 *  - Legacy simple tasks (single evaluate / solve / units): byte-compatible
 *    note-append outputs with the Stage 2 skill (existing eval set relies
 *    on them), every claim recomputed by the engine.
 *  - Step flow (multi-line chains, ink steps, hint/check/explain/practice
 *    modes, "step by step" requests): the solver in copilot/solver.ts
 *    checks each user step, locates the stop point, classifies the first
 *    mistake, and continues with canonical engine-verified steps —
 *    stacked formula elements on canvas (default), appended to the note,
 *    or chat-only. VERIFIED requires valid steps + substitution-checked
 *    final answers; the verifier below may only downgrade.
 */

import katex from "katex";
import type { Badge, Skill, SkillContext, SkillRunInput, SkillResult } from "@/lib/agent/types";
import { mathEngine, type MathEngine } from "@/lib/copilot/mathEngine";
import {
  continueSolution,
  detectVariableInEquation,
  extractClaimedRoots,
  parseEquationChain,
  selfConsistency,
  verifyDraftSolution,
  type CanonicalStep,
  type EquationStep,
} from "@/lib/copilot/solver";
import { formulaElements } from "@/lib/copilot/diagram/formula";
import { nextUid, rectSkeleton, type AnyEl } from "@/lib/canvasElements";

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

function fmt(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const r = Math.round(n);
  if (Math.abs(n - r) < 1e-9) return String(r);
  return String(parseFloat(n.toPrecision(10)));
}

function latexify(plain: string): string {
  return plain.replace(/(\d+)\/(\d+)/g, "\\frac{$1}{$2}").replace(/\^(\d)/g, "^{$1}");
}

/** Detect math content in the message / note / selection (legacy, unchanged). */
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

/* ------------------------------------------------------------------ */
/* Chain sourcing (note lines + confirmed ink transcriptions)         */
/* ------------------------------------------------------------------ */

type ChainSource = { chain: EquationStep[]; source: "note" | "ink" | "none"; unconfirmedInkSteps: number };

function chainForContext(context: SkillContext): ChainSource {
  const ink = context.inkSteps ?? [];
  const unconfirmed = ink.filter((i) => !i.confirmed);
  const noteChain = parseEquationChain(context.note, "note");
  if (noteChain.length) {
    const unconfirmedHasEq = parseEquationChain(unconfirmed.map((i) => i.text).join("\n"), "ink").length > 0;
    return { chain: noteChain, source: "note", unconfirmedInkSteps: unconfirmedHasEq ? unconfirmed.length : 0 };
  }
  const inkChain = parseEquationChain(
    ink.filter((i) => i.confirmed).map((i) => i.text).join("\n"),
    "ink",
  );
  return { chain: inkChain, source: inkChain.length ? "ink" : "none", unconfirmedInkSteps: unconfirmed.length };
}

const SELF_CONSISTENCY_RE = /double-check|verify twice|triple-check|be (really )?sure/i;

/** Optional self-consistency (plan §4): 3 model drafts, majority counted
 * among engine-VERIFIED answers only; disagreements reported honestly. */
async function maybeSelfConsistencyEvidence(
  input: SkillRunInput,
  equation: string,
  variable: string,
  engine: MathEngine,
): Promise<string[]> {
  if (!input.llm || !SELF_CONSISTENCY_RE.test(input.message)) return [];
  const drafts: string[] = [];
  for (let i = 0; i < 3; i++) {
    try {
      drafts.push(
        await input.llm(
          `Solve "${equation}" for ${variable}. Show your working, one equation per line, ending with "${variable} = <value>".`,
        ),
      );
    } catch {
      // fewer drafts; the evidence below reports what actually verified
    }
  }
  if (!drafts.length) return ["Self-consistency requested but no model drafts could be sampled."];
  const sc = await selfConsistency({ equation, variable, drafts, engine });
  const lines: string[] = [
    `Self-consistency: ${sc.verifiedCount}/${drafts.length} model draft(s) verified by substitution (offline CAS).`,
  ];
  if (sc.majority) {
    lines.push(`Majority among verified drafts: ${variable} = ${fmt(sc.majority.value)} (×${sc.majority.count}).`);
  }
  if (sc.disagreements.length > 1) {
    lines.push(`Verified drafts disagreed (${sc.disagreements.map((v) => fmt(v)).join(" vs ")}); trusting the engine steps above.`);
  }
  return lines;
}

/* ------------------------------------------------------------------ */
/* Practice set generation (answers engine-verified by construction)  */
/* ------------------------------------------------------------------ */

type PracticeSet = { problems: { equation: string; answers: number[]; answerText: string[] }[] };

async function generatePractice(equation: string, variable: string, engine: MathEngine): Promise<PracticeSet | null> {
  const step = parseEquationChain(equation, "note")[0];
  if (!step) return null;
  const [lp, rp] = await Promise.all([
    engine.call("parsePoly", step.lhs, variable),
    engine.call("parsePoly", step.rhs, variable),
  ]);
  if (!lp.ok || !rp.ok || !lp.coeffs || !rp.coeffs) return null;
  const toNums = (cs: string[]) => cs.map((s) => (s.includes("/") ? Number(s.split("/")[0]) / Number(s.split("/")[1]) : Number(s)));
  const lc = toNums(lp.coeffs);
  const rc = toNums(rp.coeffs);
  const len = Math.max(lc.length, rc.length);
  const diff: number[] = [];
  for (let i = 0; i < len; i++) diff.push((lc[i] ?? 0) - (rc[i] ?? 0));
  let deg = -1;
  for (let i = diff.length - 1; i >= 0; i--) {
    if (Math.abs(diff[i]) > 1e-12) { deg = i; break; }
  }

  const problems: PracticeSet["problems"] = [];
  const pushVerified = async (eq: string, answers: number[], answerText: string[]) => {
    const checks = await Promise.all(answers.map((v) => engine.call("verifySolution", eq, variable, v)));
    if (checks.every((c) => c.ok)) problems.push({ equation: eq, answers, answerText });
  };

  if (deg === 1) {
    const a = diff[1];
    const b = diff[0];
    const root = -b / a;
    const variants: [number, number][] = [
      [a === 0 ? 2 : a + (a >= 0 ? 1 : -1), root + 1],
      [1, root + 2],
      [a === 0 ? 3 : a + 2, root - 1],
    ];
    for (const [a2, r2] of variants) {
      const lhs = a2 === 1 ? variable : `${fmt(a2)}${variable}`;
      const eq = `${lhs} = ${fmt(a2 * r2)}`;
      await pushVerified(eq, [r2], [fmt(r2)]);
    }
  } else if (deg === 2) {
    const sol = await engine.call("solve", equation, variable);
    if (sol.kind !== "roots" || sol.roots.length !== 2 || sol.roots.some((r) => !r.exact)) return null;
    const [r1, r2] = sol.roots.map((r) => r.value);
    for (const [s1, s2] of [[1, 1], [-1, 2]] as [number, number][]) {
      const n1 = r1 + s1;
      const n2 = r2 + s2;
      const factored = `(${variable} - ${fmt(n1)})*(${variable} - ${fmt(n2)})`;
      const expanded = await engine.call("expand", factored, variable);
      if (!expanded.ok || !expanded.result) continue;
      const eq = `${expanded.result} = 0`;
      await pushVerified(eq, [n1, n2], [fmt(n1), fmt(n2)]);
    }
  } else {
    return null;
  }
  return problems.length ? { problems } : null;
}

/* ------------------------------------------------------------------ */
/* Skill                                                              */
/* ------------------------------------------------------------------ */

export function createMathSkill(engine: MathEngine = mathEngine): Skill {
  const id = "math";

  const runStepFlow = async (
    input: SkillRunInput,
    chain: EquationStep[],
    variable: string,
    source: ChainSource,
  ): Promise<SkillResult> => {
    const { message, context, mode } = input;
    const flow = await continueSolution(chain, engine);
    const wrong = flow.check.stepChecks.find((s) => !s.valid && s.mistake);
    const chainBadge: Badge =
      flow.check.firstWrongIndex == null && flow.canonical.finalVerified ? "VERIFIED" : "UNVERIFIED";
    const baseEvidence: string[] = [...flow.evidence];
    if (source.unconfirmedInkSteps > 0 && source.source === "note") {
      baseEvidence.push("Unconfirmed handwriting reading(s) were ignored — confirm them in the ink overlay to include them.");
    }

    const counterexampleLine = (value: number | undefined, prev: number | null | undefined, resid: number | null | undefined) =>
      value == null ? "" : ` Counterexample at ${variable} = ${fmt(value)} (previous sides differ by ${prev == null ? "?" : fmt(prev)}, this step's by ${resid == null ? "?" : fmt(resid)}).`;

    if (mode === "check") {
      const lines = flow.check.stepChecks.map((s) => {
        const step = chain[s.index];
        if (s.valid) return `Step ${s.index + 1}: “${step.raw}” ✓ equivalent to the previous step.`;
        return `Step ${s.index + 1}: “${step.raw}” ✗ NOT equivalent (${s.mistake ?? "error"}). ${s.explanation ?? ""}${counterexampleLine(s.counterexample?.value, s.counterexample?.prevResidual, s.counterexample?.residual)}`;
      });
      const summary =
        flow.check.firstWrongIndex == null
          ? `All ${chain.length - 1} step(s) check out${flow.canonical.finalVerified ? " and the final answer verifies by substitution" : ""}.`
          : `Your work first goes wrong at step ${(flow.check.firstWrongIndex ?? 0) + 1} (${wrong?.mistake ?? "error"}).`;
      return {
        change: undefined,
        message: `${summary}\n${lines.join("\n")}`,
        badge: chainBadge,
        badgeEvidence: baseEvidence,
        repairs: 0,
        extra: { stepFlow: true, stepFlowMode: "check" },
      };
    }

    if (mode === "hint") {
      const next = flow.nextStep;
      const hintText = wrong
        ? `Hint: step ${wrong.index + 1} goes wrong (${wrong.mistake}). ${wrong.explanation ?? ""} The correct next step from where you stopped is: ${next ? next.plain : "(no further steps — the final answer is already isolated)"}.`
        : next
          ? `Hint: your next step is ${next.plain}${next.annotation ? ` (${next.annotation})` : ""}.`
          : "You've already reached the isolated answer — nothing left to hint.";
      return {
        change: undefined,
        message: hintText,
        badge: chainBadge,
        badgeEvidence: baseEvidence,
        repairs: 0,
        extra: { stepFlow: true, stepFlowMode: "hint" },
      };
    }

    if (mode === "explain") {
      const explanation = wrong
        ? `Step ${wrong.index + 1} (“${chain[wrong.index].raw}”) does not follow from “${chain[wrong.index - 1].raw}”: ${wrong.explanation ?? ""}${counterexampleLine(wrong.counterexample?.value, wrong.counterexample?.prevResidual, wrong.counterexample?.residual)} The correct continuation is:\n${flow.continuationSteps.map((s) => `${s.plain}${s.annotation ? ` — ${s.annotation}` : ""}`).join("\n")}`
        : `Every step is equivalent to the previous one. The method:\n${flow.canonical.steps.map((s) => `${s.plain} — ${s.annotation}`).join("\n")}`;
      return {
        change: undefined,
        message: explanation,
        badge: chainBadge,
        badgeEvidence: baseEvidence,
        repairs: 0,
        extra: { stepFlow: true, stepFlowMode: "explain" },
      };
    }

    if (mode === "practice") {
      const practice = await generatePractice(chain[0].raw, variable, engine);
      if (!practice) {
        return {
          change: undefined,
          message: `I couldn't build verified practice problems from “${chain[0].raw}” (the offline CAS needs a linear/quadratic with exact roots). Try a problem like “2x + 4 = 12”.`,
          badge: "UNVERIFIED",
          badgeEvidence: ["Practice generation needs exact engine roots."],
          repairs: 0,
          extra: { stepFlow: true, stepFlowMode: "practice" },
        };
      }
      const problemLines = practice.problems.map((p, i) => `${i + 1}) ${p.equation}`).join("\n");
      const answerLines = practice.problems
        .map((p, i) => `${i + 1}) ${p.answerText.map((a) => `${variable} = ${a}`).join(" or ")}`)
        .join("\n");
      const destChat = /chat|just tell|reply here/i.test(message);
      const evidence = [`Generated ${practice.problems.length} similar problem(s); every answer was verified by substitution (offline CAS).`];
      const extra = {
        stepFlow: true,
        stepFlowMode: "practice",
        practiceCheck: practice.problems.map((p) => ({ equation: p.equation, answers: p.answers })),
      };
      if (destChat) {
        return {
          change: undefined,
          message: `Practice problems:\n${problemLines}\n\nAnswer key (check yourself first):\n${answerLines}`,
          badge: "VERIFIED",
          badgeEvidence: evidence,
          repairs: 0,
          extra,
        };
      }
      return {
        change: {
          label: "Math & science — practice set",
          note: `${context.note}\n\nPractice problems:\n${problemLines}\n\nAnswer key (check yourself first):\n${answerLines}`,
          summary: `Practice set: ${practice.problems.length} problem(s) (answers in the appendix).`,
        },
        message: `Here are ${practice.problems.length} similar problems in the note (answers in the appendix at the end — try them first!).`,
        badge: "VERIFIED",
        badgeEvidence: evidence,
        repairs: 0,
        extra,
      };
    }

    // mode "do" / "outline": continue the solution from the stop point.
    let steps: CanonicalStep[] = flow.continuationSteps;
    let badge: Badge = chainBadge;
    let repairs = 0;
    const evidence: string[] = [...baseEvidence];

    if (flow.canonical.solution.kind === "unsupported") {
      // Engine-first fallback: model draft, engine-checked, repaired ≤3.
      if (!input.llm) {
        return {
          change: undefined,
          message: `I couldn't solve “${chain[0].raw}” with the offline CAS (${flow.canonical.solution.error}) and no model is available for a checked draft.`,
          badge: "UNVERIFIED",
          badgeEvidence: evidence,
          repairs: 0,
          extra: { stepFlow: true, stepFlowMode: "do" },
        };
      }
      let draftText = "";
      try {
        draftText = await input.llm(
          `Solve "${chain[0].raw}" step by step. Output only equations, one per line, every step equivalent to the previous one, ending with "${variable} = <value>".`,
        );
      } catch {
        // drafting failed: draftText stays empty, verification below rejects it
      }
      const dv = await verifyDraftSolution({ equation: chain[0].raw, variable, draftText, llm: input.llm, engine });
      if (!dv.valid) {
        return {
          change: undefined,
          message: `The offline CAS can't solve this form yet, and the model draft didn't verify: ${dv.evidence.join(" ")}`,
          badge: "UNVERIFIED",
          badgeEvidence: [...evidence, ...dv.evidence],
          repairs: dv.repairs,
          extra: { stepFlow: true, stepFlowMode: "do" },
        };
      }
      steps = dv.steps.map((plain) => ({ plain, latex: latexify(plain), annotation: "" }));
      repairs = dv.repairs;
      badge = dv.repairs > 0 ? "FAILED-AND-REPAIRED" : "VERIFIED";
      evidence.push(...dv.evidence);
    }

    evidence.push(...(await maybeSelfConsistencyEvidence(input, chain[0].raw, variable, engine)));

    const wrongNote =
      flow.check.firstWrongIndex != null
        ? `Heads up: your step ${flow.check.firstWrongIndex + 1} is wrong (${wrong?.mistake ?? "error"}) — ${wrong?.explanation ?? "it isn't equivalent to the previous step."}\n`
        : "";
    const stepsText = steps.map((s) => `${s.plain}${s.annotation ? ` — ${s.annotation}` : ""}`).join("\n");
    const messageOut = `${wrongNote}Continuing from “${chain[flow.check.stopIndex].raw}”:\n${stepsText}`;

    const destChat = /chat|just tell|reply here/i.test(message);
    const destNote = /\bnote\b/i.test(message);
    const extra = { stepFlow: true, stepFlowMode: "do" };

    if (destChat) {
      return { change: undefined, message: messageOut, badge, badgeEvidence: evidence, repairs, extra };
    }

    if (destNote) {
      const append = steps.map((s) => s.plain).join("\n");
      const prefix = source.source === "ink" ? `\n\n${chain[0].raw}\n${append}` : `\n\n${append}`;
      return {
        change: { label: "Math & science", note: context.note + prefix, summary: messageOut },
        message: messageOut,
        badge,
        badgeEvidence: evidence,
        repairs,
        extra,
      };
    }

    // Canvas (default): stacked formulas + short annotations + boxed answer.
    try {
      const { elements, files } = await formulaElements(
        steps.map((s) => s.latex),
        {},
      );
      const els: AnyEl[] = [...elements];
      steps.forEach((s, i) => {
        const el = elements[i] as { x?: number; y?: number; width?: number } | undefined;
        if (!el || !s.annotation) return;
        els.push(
          rectSkeleton(`fx-note-${nextUid()}`, Number(el.x ?? 0) + Number(el.width ?? 0) + 16, Number(el.y ?? 0), Math.max(140, s.annotation.length * 7), 26, s.annotation, {
            backgroundColor: "transparent",
            strokeColor: "transparent",
            fillStyle: "solid",
          }),
        );
      });
      const lastEl = elements[elements.length - 1] as { x?: number; y?: number; width?: number; height?: number } | undefined;
      if (lastEl) {
        const x = Number(lastEl.x ?? 0);
        const y = Number(lastEl.y ?? 0);
        const w = Number(lastEl.width ?? 0);
        const h = Number(lastEl.height ?? 0);
        els.push(rectSkeleton(`boxed-${nextUid()}`, x - 10, y - 8, w + 20, h + 16, "", { backgroundColor: "transparent", strokeWidth: 2 }));
        els.push(rectSkeleton(`boxed-${nextUid()}`, x - 6, y - 4, w + 12, h + 8, "", { backgroundColor: "transparent", strokeWidth: 1 }));
      }
      return {
        change: { label: "Math & science — worked solution", elements: els, files, summary: messageOut },
        message: messageOut,
        badge,
        badgeEvidence: evidence,
        repairs,
        extra,
      };
    } catch (e) {
      // Formula rendering unavailable: fall back to the note (still verified).
      evidence.push(`Canvas formula rendering unavailable (${e instanceof Error ? e.message : String(e)}); wrote the steps to the note instead.`);
      const append = steps.map((s) => s.plain).join("\n");
      return {
        change: { label: "Math & science", note: `${context.note}\n\n${append}`, summary: messageOut },
        message: messageOut,
        badge,
        badgeEvidence: evidence,
        repairs,
        extra,
      };
    }
  };

  const run = async (input: SkillRunInput): Promise<SkillResult> => {
    const { message, context, mode } = input;

    // Stage 3 handwriting gate: math found only in UNCONFIRMED ink readings
    // must not be solved until the user confirms/corrects the transcription.
    const sourced = chainForContext(context);
    if (sourced.chain.length === 0 && sourced.unconfirmedInkSteps > 0) {
      const inkText = (context.inkSteps ?? []).filter((i) => !i.confirmed).map((i) => i.text).join("\n");
      if (parseEquationChain(inkText, "ink").length > 0) {
        return {
          change: undefined,
          message: "I found a math problem in your handwriting, but that reading isn't confirmed yet — correct it in the ink overlay first, then ask me to solve it.",
          badge: "UNVERIFIED",
          badgeEvidence: ["Handwriting transcription needs user confirmation before solving (Stage 3 gate)."],
          repairs: 0,
        };
      }
    }

    // Step-flow trigger: multi-line chain, guided modes, or explicit request.
    const wantsSteps = /step by step|steps|working|continue|keep going|next step/i.test(message);
    const guidedMode = mode === "hint" || mode === "check" || mode === "explain" || mode === "practice";
    if (sourced.chain.length >= 2 || (guidedMode && sourced.chain.length >= 1) || (wantsSteps && sourced.chain.length >= 1)) {
      const variable = detectVariableInEquation(sourced.chain[0].raw) ?? "x";
      return runStepFlow(input, sourced.chain, variable, sourced);
    }
    if (mode === "practice" && sourced.chain.length === 0) {
      const detection0 = detectMath(message, context.note, context.selection);
      const solveTask = detection0.tasks.find((t) => t.kind === "solve") as { equation: string; variable: string } | undefined;
      if (solveTask) {
        const chain = parseEquationChain(solveTask.equation, "note");
        if (chain.length) return runStepFlow(input, chain, solveTask.variable, sourced);
      }
    }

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
    const extra: Record<string, unknown> = { task };

    switch (task.kind) {
      case "evaluate": {
        const r = await engine.call("evaluate", task.expression);
        if (!r.ok || r.value == null) {
          return { change: undefined, message: `Could not evaluate “${task.expression}”: ${r.error ?? "unknown error"}`, badge: "UNVERIFIED", badgeEvidence: [r.error ?? "unknown error"], repairs: 0 };
        }
        changeText = `\n\n= ${r.value}`;
        badge = "VERIFIED";
        evidence = [`Recomputed “${task.expression} = ${r.value}” offline (mathjs).`];
        break;
      }
      case "solve": {
        const solution = await engine.call("solve", task.equation, task.variable);
        if (solution.kind === "roots") {
          const lines = solution.roots.map((root) => `\\(${task.variable} = ${root.exact ?? String(root.value)}\\)`);
          changeText = `\n\n${lines.join("\n")}`;
          const checks = await Promise.all(
            solution.roots.map((root) => engine.call("verifySolution", task.equation, task.variable, root.value)),
          );
          if (checks.every((c) => c.ok)) {
            badge = "VERIFIED";
            evidence = solution.roots.length === 1
              ? [`Solved for ${task.variable}: ${solution.roots[0].value}; will be re-verified by substitution in the verifier.`]
              : [`Solved for ${task.variable}: ${solution.roots.map((r) => r.value).join(", ")} (all verified by substitution).`];
          } else {
            evidence = ["Substitution check did not confirm the solution."];
          }
          extra.roots = solution.roots.map((r) => r.value);
        } else if (solution.kind === "identity") {
          changeText = `\n\nEvery value of ${task.variable} works (both sides are identical).`;
          badge = "VERIFIED";
          evidence = ["Exact polynomial reduction: the equation is an identity."];
        } else if (solution.kind === "no-solution") {
          changeText = `\n\nNo solution — the sides simplify to different constants.`;
          badge = "VERIFIED";
          evidence = ["Exact polynomial reduction leaves a nonzero constant (no solution)."];
        } else if (solution.kind === "no-real-roots") {
          changeText = `\n\nNo real solutions (discriminant < 0).`;
          badge = "VERIFIED";
          evidence = ["Exact discriminant < 0 (offline CAS) — no real roots."];
        } else {
          return {
            change: undefined,
            message: `I could not isolate “${task.variable}” in “${task.equation}” yet.`,
            badge: "UNVERIFIED",
            badgeEvidence: ["Symbolic isolation did not converge."],
            repairs: 0,
          };
        }
        evidence.push(...(await maybeSelfConsistencyEvidence(input, task.equation, task.variable, engine)));
        break;
      }
      case "equivalent": {
        const r = await engine.call("checkEquivalence", task.left, task.right);
        badge = r.equal ? "VERIFIED" : "UNVERIFIED";
        evidence = [
          `Symbolic check: ${r.symbolic ? "equal" : "not provably equal"}.`,
          `Numeric sampling: ${r.pass}/${r.samples} samples agreed.`,
        ];
        changeText = `\n\n${task.left} ${badge === "VERIFIED" ? "=" : "≠"} ${task.right}`;
        break;
      }
      case "verify": {
        const r = await engine.call("verifySolution", task.equation, task.variable, task.value);
        badge = r.ok ? "VERIFIED" : "UNVERIFIED";
        evidence = [`Substituted ${task.variable}=${task.value}: residual ≈ ${r.residual ?? "error"}.`];
        changeText = `\n\nCheck: ${task.variable} = ${task.value} ${r.ok ? "✓" : "✗"}`;
        break;
      }
      case "units": {
        const r = await engine.call("convertUnits", task.value, task.from, task.to);
        if (!r.ok || r.value == null) {
          return { change: undefined, message: `Unit conversion failed: ${r.error ?? "unknown error"}`, badge: "UNVERIFIED", badgeEvidence: [r.error ?? "unknown error"], repairs: 0 };
        }
        badge = "VERIFIED";
        evidence = [`mathjs unit conversion: ${task.value} ${task.from} = ${r.value} ${task.to}.`];
        changeText = `\n\n= ${r.value} ${task.to}`;
        break;
      }
      case "plot": {
        const pts = await engine.call("plotPoints", task.expression, "x", task.xMin, task.xMax);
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
      extra,
    };
  };

  const verifier = async (input: SkillRunInput, result: SkillResult): Promise<SkillResult> => {
    const extra = (result.extra ?? {}) as {
      task?: MathTask;
      roots?: number[];
      stepFlow?: boolean;
      stepFlowMode?: string;
      practiceCheck?: { equation: string; answers: number[] }[];
    };

    // Step-flow results: independent re-check, downgrade-only (never upgrade).
    if (extra.stepFlow) {
      if (extra.stepFlowMode === "practice" && extra.practiceCheck) {
        let ok = extra.practiceCheck.length > 0;
        for (const p of extra.practiceCheck) {
          for (const v of p.answers) {
            const variable = detectVariableInEquation(p.equation) ?? "x";
            const c = await engine.call("verifySolution", p.equation, variable, v);
            if (!c.ok) ok = false;
          }
        }
        if (result.badge === "VERIFIED" && !ok) {
          return { ...result, badge: "UNVERIFIED", badgeEvidence: [...result.badgeEvidence, "Practice answers did not all re-verify by substitution."] };
        }
        return result;
      }
      const sourced = chainForContext(input.context);
      if (sourced.chain.length === 0) return result;
      const flow = await continueSolution(sourced.chain, engine);
      const verifiedClaim = flow.check.firstWrongIndex == null && flow.canonical.finalVerified;
      if (result.badge === "VERIFIED" && !verifiedClaim) {
        return {
          ...result,
          badge: "UNVERIFIED",
          badgeEvidence: [
            ...result.badgeEvidence,
            `Independent re-check failed: ${flow.check.firstWrongIndex != null ? `step ${flow.check.firstWrongIndex + 1} is not equivalent to the previous step` : "the final answer does not verify by substitution"}.`,
          ],
        };
      }
      return result;
    }

    const { task } = extra;
    if (!task) return result;

    switch (task.kind) {
      case "solve": {
        const { variable, equation } = task;
        const note = result.change?.note ?? "";
        const all = extractClaimedRoots(note, variable);
        if (!all.length) return result;
        // Compare the LAST k claims with the engine's k roots (k from the
        // engine itself, so a wrong appended answer can't sneak through).
        const solution = await engine.call("solve", equation, variable);
        if (solution.kind === "roots") {
          const claimed = all.slice(-solution.roots.length);
          const claimedSorted = [...claimed].sort((a, b) => a - b);
          const expected = solution.roots.map((r) => r.value).sort((a, b) => a - b);
          const setMatches =
            claimedSorted.length === expected.length &&
            claimedSorted.every((v, i) => Math.abs(v - expected[i]) <= 1e-9 * Math.max(1, Math.abs(v)));
          const checks = await Promise.all(claimed.map((v) => engine.call("verifySolution", equation, variable, v)));
          const ok = setMatches && checks.every((c) => c.ok);
          return ok
            ? { ...result, badge: "VERIFIED", badgeEvidence: [`VERIFIED: substituting ${variable} = ${claimed.join(", ")} into “${equation}” balances.`, ...result.badgeEvidence] }
            : { ...result, badge: "UNVERIFIED", badgeEvidence: ["Substitution check did not confirm the solution."] };
        }
        // Non-root kinds: the LAST claimed plain value must not contradict.
        const value = all[all.length - 1];
        const c = await engine.call("verifySolution", equation, variable, value);
        return c.ok
          ? { ...result, badge: "VERIFIED", badgeEvidence: [`VERIFIED: substituting ${variable}=${value} into “${equation}” balances.`, ...result.badgeEvidence] }
          : { ...result, badge: "UNVERIFIED", badgeEvidence: ["Substitution check did not confirm the solution."] };
      }
      case "verify": {
        const r = await engine.call("verifySolution", task.equation, task.variable, task.value);
        return {
          ...result,
          badge: r.ok ? "VERIFIED" : "UNVERIFIED",
          badgeEvidence: [r.ok ? "Solution verified by substitution (offline arithmetic)." : "Substitution check failed — the proposed value does not satisfy the equation."],
        };
      }
      case "equivalent": {
        const r = await engine.call("checkEquivalence", task.left, task.right);
        return {
          ...result,
          badge: r.equal ? "VERIFIED" : "UNVERIFIED",
          badgeEvidence: [`Equivalence: ${r.pass}/${r.samples} numeric samples agreed; symbolic: ${r.symbolic ? "yes" : "no"}.`],
        };
      }
      case "evaluate": {
        const r = await engine.call("evaluate", task.expression);
        const confirmed = r.ok && r.value != null && (result.change?.note?.includes(String(r.value)) ?? false);
        return {
          ...result,
          badge: confirmed ? "VERIFIED" : "UNVERIFIED",
          badgeEvidence: [`Independently recomputed “${task.expression} = ${r.ok ? r.value : r.error}”.`],
        };
      }
      case "units": {
        const r = await engine.call("convertUnits", task.value, task.from, task.to);
        const confirmed = r.ok && r.value != null && (result.change?.note?.includes(String(r.value)) ?? false);
        return {
          ...result,
          badge: confirmed ? "VERIFIED" : "UNVERIFIED",
          badgeEvidence: [`Unit re-check: ${task.value} ${task.from} = ${r.ok ? r.value : "?"} ${task.to}.`],
        };
      }
      case "plot": {
        const pts = await engine.call("plotPoints", task.expression, "x", task.xMin, task.xMax);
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
      "You are the Math & science skill. Solutions are computed by the offline CAS engine and checked step by step; " +
      "never claim a numeric result without the engine confirming it. For multi-step work, show equivalent steps only, " +
      "end with the isolated answer, and say your result is UNVERIFIED if the checker rejected any step.",
    tools: ["read-note", "read-selection", "propose-change", "compute"],
    modes: ["do", "hint", "check", "explain", "practice"],
    verifier,
    examples: ["solve 2x + 4 = 12", "convert 5 km to m", "check (a+b)^2 = a^2 + 2ab + b^2", "plot sin(x) from -5 to 5"],
    run,
  };
}
