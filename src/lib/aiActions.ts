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
): Promise<T> {
  let lastErr = "";
  for (let i = 0; i <= max; i++) {
    if (signal?.aborted) throw new Error("AI request cancelled.");
    const p = i === 0 ? prompt : `${prompt}\n\nPrevious output failed validation: ${lastErr}. Fix and return valid JSON.`;
    try {
      const raw = await llmComplete(p, schema, signal);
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

export function rewriteNote(text: string, signal?: AbortSignal): Promise<Rewrite> {
  return runWithRetry(
    `Expand and rewrite the following markdown note. Improve clarity and structure, preserve all facts, ` +
      `keep markdown formatting (headings, lists, checkboxes).\n\n${text}`,
    RewriteJsonSchema,
    RewriteSchema,
    2,
    signal,
  );
}
