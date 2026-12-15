/**
 * Knowledge limits (Stage 3).
 *
 * Every question/run is classified as one of:
 *  - "from-your-notes": answered by citing passages from the user's boards.
 *  - "computable": solved offline by a tool (CAS / arithmetic / sandbox).
 *  - "general-knowledge": model knowledge only — always labelled with a caveat.
 *  - "needs-current-information": the model cannot know; must say so and
 *    suggest how to verify, never fabricate.
 *
 * Deterministic heuristics over the message + routing. No model call, so it
 * is fully unit-testable and works offline / without the sidecar.
 */

import type { Classification, QuestionClass } from "./types";

const CURRENT_CUES = [
  "today", "tonight", "current", "currently", "latest", "news", "weather",
  "stock", "price of", "as of", "this week", "this month", "this year",
  "just happened", "breaking", "score of", "who won",
];

const COMPUTABLE_CUES = [
  "calculate", "compute", "convert", "solve", "equation", "total", "sum",
  "average", "percent", "x =", "plot", "graph", "function", "evaluate",
];

const GENERAL_CUES = [
  "what is", "who is", "when did", "how does", "how do", "why does", "why do",
  "explain", "define", "meaning of", "capital of", "difference between",
];

const NOTES_CUES = [
  "my notes", "my note", "in my board", "from my notes", "according to my",
  "what did i write", "search my", "recall",
];

export function classifyQuestion(message: string, context: { note: string; canvasText: string }): Classification {
  const m = message.toLowerCase();
  const hasNotes = context.note.trim().length > 0 || context.canvasText.trim().length > 0;
  const hasCue = (cues: string[]) => cues.some((c) => m.includes(c));

  if (hasCue(CURRENT_CUES)) {
    return {
      cls: "needs-current-information",
      caveat: "I'm not sure — this needs current information, which I can't access offline. I won't guess.",
      howToVerify: "Check a reliable live source (news site, official page) with your browser. Connect via Settings only if you've enabled web access.",
    };
  }

  if (hasCue(COMPUTABLE_CUES)) {
    return {
      cls: "computable",
      caveat: "",
      howToVerify: "Verified offline by recomputation; check the evidence shown.",
    };
  }

  if (hasCue(NOTES_CUES) || (hasNotes && hasCue(GENERAL_CUES))) {
    return {
      cls: "from-your-notes",
      caveat: "",
      howToVerify: "Answers quote your notes; open the cited board to confirm.",
    };
  }

  if (hasCue(GENERAL_CUES)) {
    return {
      cls: "general-knowledge",
      caveat: "Model knowledge only (UNVERIFIED) — check before relying on this.",
      howToVerify: "Cross-check against a trusted reference (textbook, official docs, or your own notes).",
    };
  }

  return {
    cls: hasNotes ? "from-your-notes" : "general-knowledge",
    caveat: hasNotes ? "" : "I'm not sure — little context available; treat this as unverified.",
    howToVerify: hasNotes ? "Confirm against your notes." : "Verify before relying on this; it is not from your notes.",
  };
}

export function classLabel(cls: QuestionClass): string {
  switch (cls) {
    case "from-your-notes":
      return "From your notes";
    case "computable":
      return "Computable (verified offline)";
    case "general-knowledge":
      return "General knowledge (unverified)";
    case "needs-current-information":
      return "Needs current information";
  }
}

/** Honest "not sure" family of messages (the data contract: never invent). */
export function notSureMessage(cls: QuestionClass): string {
  switch (cls) {
    case "needs-current-information":
      return "I'm not sure — I can't access current information offline. Here's how to check…";
    case "general-knowledge":
      return "I'm not 100% sure (model knowledge). Verify before using…";
    default:
      return "Let me check your notes / compute it…";
  }
}
