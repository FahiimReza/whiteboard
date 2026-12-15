import { z } from "zod";

export const FlowchartSchema = z.object({
  nodes: z.array(z.object({ id: z.string(), label: z.string(), x: z.number(), y: z.number() })),
  edges: z.array(z.object({ from: z.string(), to: z.string() })),
});
export type Flowchart = z.infer<typeof FlowchartSchema>;

export const ClusterSchema = z.object({
  clusters: z.array(z.object({ name: z.string(), ids: z.array(z.string()) })),
});
export type Clusters = z.infer<typeof ClusterSchema>;

export const SummarySchema = z.object({
  summary: z.string(),
  tasks: z.array(z.string()),
});
export type Summary = z.infer<typeof SummarySchema>;

export const RewriteSchema = z.object({ text: z.string() });
export type Rewrite = z.infer<typeof RewriteSchema>;

// Strict JSON Schemas for llama.cpp response_format (all props required).
const strictObj = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const FlowchartJsonSchema = strictObj(
  {
    nodes: {
      type: "array",
      items: strictObj(
        { id: { type: "string" }, label: { type: "string" }, x: { type: "number" }, y: { type: "number" } },
        ["id", "label", "x", "y"],
      ),
    },
    edges: {
      type: "array",
      items: strictObj({ from: { type: "string" }, to: { type: "string" } }, ["from", "to"]),
    },
  },
  ["nodes", "edges"],
);

export const ClusterJsonSchema = strictObj(
  {
    clusters: {
      type: "array",
      items: strictObj(
        { name: { type: "string" }, ids: { type: "array", items: { type: "string" } } },
        ["name", "ids"],
      ),
    },
  },
  ["clusters"],
);

export const SummaryJsonSchema = strictObj(
  {
    summary: { type: "string" },
    tasks: { type: "array", items: { type: "string" } },
  },
  ["summary", "tasks"],
);

export const RewriteJsonSchema = strictObj({ text: { type: "string" } }, ["text"]);
