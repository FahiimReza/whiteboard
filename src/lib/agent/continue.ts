/**
 * "Continue where I stopped" — generic tool available to every skill.
 *
 * Finds the end of the user's work (last section / step / paragraph / code
 * block / list item), summarizes what they have, and helps the model propose
 * the next part in the same style and format. When it is genuinely unsure
 * where the user stopped (empty note, or a trailing fragment that could be a
 * title rather than a half-written thought), it reports `askUser: true` so
 * the UI asks the user exactly once per session.
 *
 * Pure + deterministic: no model call here, so it is fully unit-testable.
 */

export type StopPoint = {
  kind: "empty" | "heading" | "paragraph" | "list" | "code" | "ambiguous";
  /** The last content block's text (without the leading markers). */
  text: string;
  /** Zero-based block index. */
  index: number;
  /** 1-based line number of the block start. */
  line: number;
  /** 0..1 — how sure we are this block is where the user stopped. */
  confidence: number;
  /** One-line summary of everything above the stop point. */
  summary: string;
};

export type ContinueAnalysis = {
  stopPoint: StopPoint;
  /** True when the UI should ask the user "where did you stop?" once. */
  askUser: boolean;
  /** Prompt fragment to give the model so it continues in the same style. */
  styleHint: string;
};

const TRAILING_CONJUNCTION = /,(?:\s*(?:and|or|but|so|yet))\s*$/i;
const FRAGMENT_MAX = 40;

/** Split a note into blocks, keeping fenced code blocks intact. */
function splitBlocks(note: string): { text: string; startLine: number; raw: string }[] {
  const lines = note.split("\n");
  const blocks: { text: string; startLine: number; raw: string }[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^(\s*)(`{3,}|~{3,})(\s*\S*)?\s*$/);
    if (fence) {
      const startLine = i + 1;
      const close = lines.indexOf(fence[1] + fence[2], i + 1);
      const end = close < 0 ? lines.length - 1 : close;
      const blockLines = lines.slice(i, end + 1);
      blocks.push({ text: blockLines.join("\n"), startLine, raw: blockLines.join("\n") });
      i = end + 1;
      continue;
    }
    // gather a paragraph/list run until a blank line
    const j = lines.indexOf("", i);
    const end = j < 0 ? lines.length : j;
    const blockLines = lines.slice(i, end);
    const text = blockLines.join("\n").trim();
    if (text) blocks.push({ text, startLine: i + 1, raw: blockLines.join("\n") });
    i = end + 1;
    if (j < 0) break;
  }
  return blocks;
}

/** Summarize all content above (and including) the stop point, briefly. */
function summarizeAbove(note: string, upToLine: number): string {
  const lines = note.split("\n");
  const head = lines.slice(0, upToLine).join("\n").trim();
  const headings = head.match(/^(#{1,6})\s+(.+)$/gm) ?? [];
  const listCount = (head.match(/^([ \t]*)[-*+]\s+/gm) ?? []).length;
  const codeFences = (head.match(/^(`{3,}|~{3,})/gm) ?? []).length;
  const parts: string[] = [];
  if (headings.length) parts.push(`${headings.length} heading(s): ${headings.slice(-3).map((h) => h.replace(/^#+\s*/, "")).join(", ")}`);
  if (listCount) parts.push(`${listCount} list item(s)`);
  if (codeFences) parts.push(`${codeFences / 2} code block(s)`);
  const para = head.split("\n\n").filter((b) => b.trim()).length;
  parts.push(`${para} paragraph(s)`);
  return parts.join("; ");
}

export function detectStopPoint(note: string): StopPoint {
  const blocks = splitBlocks(note);
  if (!blocks.length) {
    return { kind: "empty", text: "", index: -1, line: 0, confidence: 0, summary: "Nothing written yet." };
  }
  const last = blocks[blocks.length - 1];
  const trimmed = last.text.trim();

  let kind: StopPoint["kind"];
  let confidence: number;

  const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
  if (fenceMatch) {
    kind = "code";
    confidence = 0.9;
  } else if (/^([ \t]*)[-*+]\s/.test(trimmed) || /^([ \t]*)\d+\.\s/.test(trimmed)) {
    kind = "list";
    confidence = 0.85;
  } else if (/^#{1,6}\s/.test(trimmed)) {
    kind = "heading";
    confidence = 0.55;
  } else {
    kind = "paragraph";
    confidence = 0.8;
  }

  // A trailing fragment (short, or ends mid-thought) lowers confidence only
  // when it looks more like a title than a started thought.
  if (kind === "paragraph" && trimmed.length < FRAGMENT_MAX && !TRAILING_CONJUNCTION.test(trimmed) && !/[.!?]$/.test(trimmed)) {
    kind = "ambiguous";
    confidence = 0.45;
  }

  return {
    kind,
    text: trimmed,
    index: blocks.length - 1,
    line: last.startLine,
    confidence,
    summary: summarizeAbove(note, last.startLine + last.text.split("\n").length),
  };
}

export function analyzeContinue(note: string, alreadyAsked: boolean): ContinueAnalysis {
  const stop = detectStopPoint(note);
  const askUser = stop.kind === "empty" || (stop.kind === "ambiguous" && !alreadyAsked);

  let styleHint: string;
  switch (stop.kind) {
    case "empty":
      styleHint = "The note is empty. Ask the user what they want to write before proposing anything.";
      break;
    case "heading":
      styleHint = `The note ends with a heading (“${stop.text}”) and nothing under it yet. Continue with the first section/paragraph under that heading, matching the heading's tone.`;
      break;
    case "list":
      styleHint = `The note ends with a list item: “${stop.text}”. Add the next list item(s) in the same style, continuing the sequence.`;
      break;
    case "code":
      styleHint = `The note ends with a code block. Continue the code in the same language and style; do not rewrite what is already there.`;
      break;
    case "paragraph":
      styleHint = `The note ends with: “${stop.text}”. Continue with the next paragraph in the same voice and format, picking up exactly where that sentence ends.`;
      break;
    case "ambiguous":
      styleHint = `It is unclear where the user stopped (trailing fragment: “${stop.text}”). Ask them once before writing.`;
      break;
  }

  return { stopPoint: stop, askUser, styleHint };
}

/** Prompt the model to continue from the stop point. */
export function continuePrompt(message: string, stop: StopPoint, note: string): string {
  const above = note.split("\n").slice(0, stop.line + stop.text.split("\n").length).join("\n");
  return (
    `Continue the user's notes where they stopped. Do not rewrite what is already there. ` +
    `Propose only the next part, in the same voice, style, and format.\n\n` +
    `Context above the stop point:\n---\n${above}\n---\n\n` +
    `Stop point (${stop.kind}, line ${stop.line}):\n${stop.text}\n\n` +
    `User's request: ${message}\n\n` +
    `Return the continuation only (the text to append after the stop point), ` +
    `no quotes, no markdown fences, no commentary.`
  );
}
