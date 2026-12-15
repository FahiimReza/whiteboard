import { z } from "zod";
import { llmComplete } from "./aiClient";
import {
  ClusterJsonSchema,
  ClusterSchema,
  FlowchartJsonSchema,
  FlowchartSchema,
  RewriteJsonSchema,
  RewriteSchema,
  SummaryJsonSchema,
  SummarySchema,
  type Clusters,
  type Flowchart,
  type Rewrite,
  type Summary,
} from "./schemas";

export async function runWithRetry<T>(
  prompt: string,
  schema: unknown,
  zodSchema: z.ZodType<T>,
  max = 2,
  signal?: AbortSignal,
  opts: { temperature?: number } = {},
): Promise<T> {
  let lastErr = "";
  for (let i = 0; i <= max; i++) {
    if (signal?.aborted) throw new Error("AI request cancelled.");
    const p = i === 0 ? prompt : `${prompt}\n\nPrevious output failed validation: ${lastErr}. Fix and return valid JSON.`;
    try {
      const raw = await llmComplete(p, schema, signal, opts);
      return zodSchema.parse(JSON.parse(raw));
    } catch (e) {
      if (signal?.aborted) throw new Error("AI request cancelled.");
      lastErr = String(e);
    }
  }
  throw new Error(lastErr);
}

export type CanvasTextItem = { id: string; text: string };

/** Cap items sent to the model so huge/cluttered canvases stay fast and
 * within context; items beyond the cap are left in place. */
export const MAX_CLUSTER_ITEMS = 60;

export function clusterElements(itemsIn: CanvasTextItem[], signal?: AbortSignal): Promise<Clusters> {
  const items = itemsIn.slice(0, MAX_CLUSTER_ITEMS);
  const list = items.map((i) => `- id=${i.id}: ${i.text}`).join("\n");
  const omitted = itemsIn.length > items.length ? `\n(Note: ${itemsIn.length - items.length} additional items were omitted.)` : "";
  return runWithRetry(
    `Group the following whiteboard text items into named topic clusters. ` +
      `Every item id must appear in exactly one cluster. Use only the ids given.${omitted}\n\n${list}`,
    ClusterJsonSchema,
    ClusterSchema,
    2,
    signal,
  );
}

export function summarizeText(text: string, signal?: AbortSignal): Promise<Summary> {
  return runWithRetry(
    `Summarize the following notes in 2-4 sentences and extract concrete action items as short tasks.\n\n${text}`,
    SummaryJsonSchema,
    SummarySchema,
    2,
    signal,
  );
}

export function generateFlowchart(text: string, signal?: AbortSignal): Promise<Flowchart> {
  return runWithRetry(
    `Create a simple flowchart from the following text. Give each node a short snake_case id and a short label. ` +
      `x/y are layout hints (rough positions, any numbers are OK).\n\n${text}`,
    FlowchartJsonSchema,
    FlowchartSchema,
    2,
    signal,
  );
}

const REWRITE_PROMPT =
  `Expand and rewrite the following markdown note. Improve clarity and structure, preserve all facts, ` +
  `keep markdown formatting (headings, lists, checkboxes).\n\n`;

const REWRITE_RETRY_PROMPT =
  `The previous rewrite was almost identical to the original, which is not acceptable. Rewrite the note ` +
  `substantially: restructure it with clear markdown headings, expand thin or cryptic parts into full ` +
  `sentences, group related points into lists, and improve transitions — while preserving every fact ` +
  `and keeping markdown formatting (headings, lists, checkboxes). Do not copy the original sentences ` +
  `verbatim.\n\n`;

/** Word-set Jaccard similarity in [0,1] (case/punctuation-insensitive). */
export function textSimilarity(a: string, b: string): number {
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const wa = words(a);
  const wb = words(b);
  if (!wa.size && !wb.size) return 1;
  let inter = 0;
  for (const w of wa) if (wb.has(w)) inter++;
  const union = wa.size + wb.size - inter;
  return union === 0 ? 1 : inter / union;
}

/** True when `b` adds/changes essentially nothing over `a`: same words,
 * similar length, or identical after whitespace normalisation. Small
 * notes (few words) are judged by normalised equality only, since a word
 * or two of difference is a real rewrite at that size. */
export function isNearIdentical(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  if (norm(a) === norm(b)) return true;
  const lenA = a.trim().length;
  const lenB = b.trim().length;
  if (!lenA || !lenB) return lenA === lenB;
  const ratio = Math.min(lenA, lenB) / Math.max(lenA, lenB);
  return ratio >= 0.85 && textSimilarity(a, b) >= 0.92;
}

export async function rewriteNote(text: string, signal?: AbortSignal): Promise<Rewrite> {
  const first = await runWithRetry(REWRITE_PROMPT + text, RewriteJsonSchema, RewriteSchema, 2, signal);
  if (!isNearIdentical(text, first.text)) return first;
  // Model echoed the input: retry once, stronger instruction + higher temp.
  const second = await runWithRetry(REWRITE_RETRY_PROMPT + text, RewriteJsonSchema, RewriteSchema, 2, signal, {
    temperature: 0.9,
  });
  if (isNearIdentical(text, second.text)) {
    throw new Error(
      "The AI returned the note almost unchanged even after a retry with stronger instructions — nothing was applied. Try again, or edit the note manually.",
    );
  }
  return second;
}
