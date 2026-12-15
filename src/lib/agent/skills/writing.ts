/**
 * Writing & language skill — Stage 2.4.
 *
 * Outline / expand / tighten / change tone / fix grammar / translate /
 * summarize — driven by the local model, with deterministic guards:
 *  - echo/no-op detection (reuses lib/aiActions isNearIdentical)
 *  - fact preservation: every quoted span in the output must exist verbatim
 *    in the input (quote-exists check → VERIFIED)
 *  - one automatic retry when the result is a no-op
 * Never changes facts; preserves the author's voice.
 */

import { isNearIdentical } from "@/lib/aiActions";
import { RewriteJsonSchema } from "@/lib/schemas";
import { looksLikeCanvasOpsJson, unwrapTextEnvelope } from "@/lib/jsonText";
import type { Badge, Skill, SkillRunInput, SkillResult } from "@/lib/agent/types";

const TASKS: Record<string, { prompt: string; label: string }> = {
  outline: {
    prompt: `Create a structured outline of the following note. Preserve every fact and keep the author's voice. Return markdown headings and bullet lists only — no added commentary.\n\n`,
    label: "Outline",
  },
  expand: {
    prompt: `Expand the following note: thin or cryptic parts become full sentences, related points are grouped into lists, transitions are improved. Preserve every fact and the author's voice; keep markdown formatting.\n\n`,
    label: "Expand",
  },
  tighten: {
    prompt: `Tighten the following note: remove redundancy and wordiness while preserving every fact, the author's voice, and markdown formatting (headings, lists, checkboxes). Return the tightened note only.\n\n`,
    label: "Tighten",
  },
  tone: {
    prompt: `Rewrite the following note in a different tone while preserving every fact, the author's intent, and markdown formatting. Do not add or remove information.\n\n`,
    label: "Change tone",
  },
  grammar: {
    prompt: `Fix grammar, spelling, and punctuation in the following note. Preserve every fact, the author's voice, and markdown formatting. Do not rewrite sentences that are already correct.\n\n`,
    label: "Fix grammar",
  },
  translate: {
    prompt: `Translate the following note into the target language requested by the user. Preserve every fact, formatting, and the author's voice as far as the target language allows.\n\n`,
    label: "Translate",
  },
  summarize: {
    prompt: `Summarize the following note in 2-4 sentences plus a bullet list of key points. Preserve every fact; do not introduce information not present in the note.\n\n`,
    label: "Summarize",
  },
};

function findQuotes(output: string): string[] {
  const quotes: string[] = [];
  const m = output.match(/`([^`]+)`/g) ?? [];
  for (const q of m) quotes.push(q.slice(1, -1));
  const dq = output.match(/"([^"]+)"/g) ?? [];
  for (const q of dq) quotes.push(q.slice(1, -1));
  return quotes;
}

function factsPreserved(input: string, output: string): { ok: boolean; evidence: string[] } {
  const quotes = findQuotes(output);
  const missing: string[] = [];
  for (const q of quotes) {
    if (!input.includes(q)) missing.push(q);
  }
  return { ok: missing.length === 0, evidence: missing.length ? [`Quotes not found in source: ${missing.slice(0, 3).join("; ")}`] : [`All ${quotes.length} quoted span(s) exist verbatim in the source note.`] };
}

export function createWritingSkill(): Skill {
  const id = "writing";

  const run = async (input: SkillRunInput): Promise<SkillResult> => {
    const { message, context, mode } = input;
    const text = context.selection || context.note;
    if (!text.trim()) {
      return {
        change: undefined,
        message: "Nothing to work on — write some text first, or select a passage.",
        badge: "UNVERIFIED",
        badgeEvidence: ["Empty input."],
        repairs: 0,
      };
    }

    // Pick the task from the user's request.
    const m = message.toLowerCase();
    let taskKey = "tighten";
    if (m.includes("outline") || m.includes("structure")) taskKey = "outline";
    else if (m.includes("expand")) taskKey = "expand";
    else if (m.includes("tighten") || m.includes("shorten") || m.includes("condense")) taskKey = "tighten";
    else if (m.includes("tone")) taskKey = "tone";
    else if (m.includes("grammar") || m.includes("spelling") || m.includes("proofread")) taskKey = "grammar";
    else if (m.includes("translat")) taskKey = "translate";
    else if (m.includes("summar")) taskKey = "summarize";

    const task = TASKS[taskKey];

    let result: string;
    let repairs = 0;
    const llm = input.llm;
    if (!llm && !input.llmStructured) {
      return {
        change: undefined,
        message: "No model callback provided to the writing skill.",
        badge: "UNVERIFIED",
        badgeEvidence: ["Missing llm callback."],
        repairs: 0,
      };
    }
    const callText = async (prompt: string): Promise<string> =>
      input.llmStructured
        ? unwrapTextEnvelope(await input.llmStructured(prompt, RewriteJsonSchema))
        : (llm as (p: string) => Promise<string>)(prompt);

    // Attempt 1
    const first = await callText(task.prompt + text);
    if (isNearIdentical(text, first) && mode !== "explain") {
      // Attempt 2: stronger instruction
      const retryPrompt =
        `The previous output was almost identical to the input, which is not acceptable for a "${task.label}" request. ` +
        `Rewrite substantially while preserving every fact and the author's voice.\n\n${text}`;
      result = await callText(retryPrompt + text);
      repairs = 1;
    } else {
      result = first;
    }

    if (looksLikeCanvasOpsJson(result)) {
      return {
        change: undefined,
        message: "The model returned canvas-drawing JSON instead of note text — nothing was written to your note. Try asking for the drawing explicitly (it routes to the canvas skill).",
        badge: "UNVERIFIED",
        badgeEvidence: ["Model output was canvas-ops JSON; refused as a note change."],
        repairs,
        extra: { taskKey, original: text, result },
      };
    }

    const echoed = isNearIdentical(text, result);
    const facts = factsPreserved(text, result);

    let badge: Badge;
    let evidence: string[];
    if (echoed) {
      badge = "UNVERIFIED";
      evidence = ["Output is a near-identical echo of the input — no meaningful change (even after retry)."];
    } else if (!facts.ok) {
      badge = "UNVERIFIED";
      evidence = facts.evidence;
    } else {
      badge = "VERIFIED";
      evidence = facts.evidence;
    }

    let messageOut: string;
    if (mode === "check") {
      messageOut = `Writing check (${task.label}): ${echoed ? "no real change detected." : "proposed rewrite ready."} ${evidence.join(" ")}`;
    } else if (mode === "hint") {
      messageOut = `Hint (${task.label}): ${hintFor(taskKey)}`;
    } else if (mode === "outline") {
      messageOut = result;
    } else {
      messageOut = `${task.label} result ready — review the diff in the preview before Accepting.`;
    }

    return {
      change: echoed
        ? undefined
        : { label: `Writing: ${task.label}`, note: result, summary: messageOut },
      message: messageOut,
      badge,
      badgeEvidence: evidence,
      repairs,
      extra: { taskKey, original: text, result },
    };
  };

  const verifier = async (_input: SkillRunInput, result: SkillResult): Promise<SkillResult> => {
    const extra = result.extra ?? {};
    const { original, result: out } = extra as { original?: string; result?: string };
    if (!original || !out) return result;
    const echoed = isNearIdentical(original, out);
    const facts = factsPreserved(original, out);
    const badge: Badge = echoed || !facts.ok ? "UNVERIFIED" : "VERIFIED";
    return {
      ...result,
      badge,
      badgeEvidence: [
        echoed ? "Output echoes the input (no-op)." : "Output differs meaningfully from the input.",
        ...facts.evidence,
      ],
      repairs: result.repairs ?? 0,
    };
  };

  return {
    id,
    name: "Writing & language",
    description: "Outline, expand, tighten, change tone, fix grammar, translate, summarize — with fact preservation.",
    detect: {
      keywords: ["outline", "expand", "tighten", "tone", "grammar", "translate", "summarize", "rewrite", "proofread"],
      patterns: [/(outline|expand|tighten|tone|grammar|translat|summar)/i],
      requiresContent: true,
    },
    systemGuidance:
      "You are the Writing & language skill. Preserve every fact and the author's voice. " +
      "Never invent information. If asked to translate, keep formatting. " +
      "Return only the rewritten text, no preamble.",
    tools: ["read-note", "read-selection", "propose-change", "ask-user"],
    modes: ["do", "hint", "check", "explain", "outline"],
    verifier,
    examples: ["tighten this paragraph", "outline my notes", "translate into Spanish", "fix grammar"],
    run,
  };
}

function hintFor(taskKey: string): string {
  switch (taskKey) {
    case "outline":
      return "I'd group this into sections by topic, then list the key points under each.";
    case "expand":
      return "I'd expand the thin parts into full sentences and group related points.";
    case "tighten":
      return "I'd cut redundancy and keep one sentence per idea.";
    case "tone":
      return "I'd rephrase for the tone you want without changing any facts.";
    case "grammar":
      return "I'd fix spelling and punctuation only, leaving correct sentences alone.";
    case "translate":
      return "I'd translate while keeping facts and formatting intact.";
    case "summarize":
      return "I'd give a 2-4 sentence summary plus key bullet points.";
  }
  return "I'd review the text and propose a specific change.";
}
