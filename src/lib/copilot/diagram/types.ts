/**
 * DiagramSpec DSL (AI Co-Pilot v2 Stage 4): the model outputs a small
 * discriminated spec — never coordinates. Layout + rendering here are
 * deterministic code. Zod validates every spec; JSON schemas (derived
 * from the same Zod shapes via zod-to-json-schema in zod v4) constrain
 * the server grammar for structured calls.
 */
import { z } from "zod";

const Id = z.string().min(1).max(60);
const Label = z.string().min(1).max(200);
const OptLabel = z.string().max(200).optional();

export const NodeShapeSchema = z.enum(["start", "process", "decision", "end", "io"]);
export type NodeShape = z.infer<typeof NodeShapeSchema>;

export const FlowchartSpecSchema = z.object({
  kind: z.literal("flowchart"),
  title: OptLabel,
  nodes: z.array(z.object({ id: Id, label: Label, shape: NodeShapeSchema.optional() })).min(1).max(40),
  edges: z.array(z.object({ from: Id, to: Id, label: OptLabel })).max(80).default([]),
});

export const MindmapSpecSchema = z.object({
  kind: z.literal("mindmap"),
  title: OptLabel,
  root: Label,
  branches: z.array(z.object({ id: Id.optional(), label: Label, items: z.array(Label).max(12).optional() })).min(1).max(16),
});

export const SequenceSpecSchema = z.object({
  kind: z.literal("sequence"),
  title: OptLabel,
  actors: z.array(Label).min(2).max(8),
  messages: z.array(z.object({ from: z.number().int().min(0), to: z.number().int().min(0), label: Label })).min(1).max(30),
});

export const ErSpecSchema = z.object({
  kind: z.literal("er"),
  title: OptLabel,
  entities: z.array(z.object({ name: Label, fields: z.array(Label).max(10).optional() })).min(1).max(12),
  relations: z.array(z.object({ from: Label, to: Label, label: OptLabel })).max(30).default([]),
});

export const ClassSpecSchema = z.object({
  kind: z.literal("class"),
  title: OptLabel,
  classes: z.array(z.object({ name: Label, attributes: z.array(Label).max(10).optional(), methods: z.array(Label).max(10).optional() })).min(1).max(12),
  relations: z.array(z.object({ from: Label, to: Label, label: OptLabel, rel: z.enum(["association", "inheritance", "aggregation"]).optional() })).max(30).default([]),
});

export interface TreeNodeData {
  label: string;
  children?: TreeNodeData[];
}

export const TreeNodeSchema: z.ZodType<any> = z.lazy(() =>
  z.object({ label: Label, children: z.array(TreeNodeSchema).max(12).optional() }),
);

export const OrgSpecSchema = z.object({
  kind: z.literal("org"),
  title: OptLabel,
  root: TreeNodeSchema,
});

export const TimelineSpecSchema = z.object({
  kind: z.literal("timeline"),
  title: OptLabel,
  events: z.array(z.object({ label: Label, date: z.string().max(40).optional() })).min(1).max(24),
});

export const GanttSpecSchema = z.object({
  kind: z.literal("gantt"),
  title: OptLabel,
  tasks: z.array(z.object({
    label: Label,
    start: z.number().min(0).max(1000),
    end: z.number().min(0).max(1000),
    progress: z.number().min(0).max(1).optional(),
  })).min(1).max(24),
});

export const KanbanSpecSchema = z.object({
  kind: z.literal("kanban"),
  title: OptLabel,
  columns: z.array(z.object({ title: Label, cards: z.array(Label).max(20) })).min(1).max(8),
});

export const TableSpecSchema = z.object({
  kind: z.literal("table"),
  title: OptLabel,
  headers: z.array(Label).min(1).max(10),
  rows: z.array(z.array(Label)).min(1).max(30),
});

export const TreeSpecSchema = z.object({
  kind: z.literal("tree"),
  title: OptLabel,
  root: TreeNodeSchema,
});

export const GraphSpecSchema = z.object({
  kind: z.literal("graph"),
  title: OptLabel,
  nodes: z.array(z.object({ id: Id, label: Label })).min(1).max(40),
  edges: z.array(z.object({ from: Id, to: Id, label: OptLabel })).max(80).default([]),
});

export const VennSpecSchema = z.object({
  kind: z.literal("venn"),
  title: OptLabel,
  sets: z.array(z.object({ label: Label })).min(2).max(3),
});

export const ConceptSpecSchema = z.object({
  kind: z.literal("concept"),
  title: OptLabel,
  label: OptLabel,
  nodes: z.array(z.object({ id: Id, label: Label })).min(1).max(40),
  edges: z.array(z.object({ from: Id, to: Id, label: OptLabel })).max(80).default([]),
});

export const MatrixSpecSchema = z.object({
  kind: z.literal("matrix"),
  title: OptLabel,
  rows: z.array(Label).min(1).max(10),
  cols: z.array(Label).min(1).max(10),
  cells: z.array(z.array(Label)).min(1).max(30),
});

export const CycleSpecSchema = z.object({
  kind: z.literal("cycle"),
  title: OptLabel,
  steps: z.array(Label).min(2).max(16),
});

/* Extension kinds handled by the same pipeline (Stage 4 items 3–5). */

export const PlotSpecSchema = z.object({
  kind: z.literal("plot"),
  title: OptLabel,
  functions: z.array(z.object({ expr: z.string().min(1).max(200), color: z.string().max(30).optional(), label: OptLabel })).min(1).max(4),
  xMin: z.number().min(-1000).max(1000),
  xMax: z.number().min(-1000).max(1000),
  yMin: z.number().min(-10000).max(10000).optional(),
  yMax: z.number().min(-10000).max(10000).optional(),
});

export const ChartSpecSchema = z.object({
  kind: z.literal("chart"),
  title: OptLabel,
  chartType: z.enum(["bar", "line", "pie", "scatter", "histogram"]),
  labels: z.array(Label).max(30).optional(),
  values: z.array(z.number()).max(30).optional(),
  points: z.array(z.object({ x: z.number(), y: z.number(), label: OptLabel })).max(60).optional(),
});

export const GeometrySpecSchema = z.object({
  kind: z.literal("geometry"),
  title: OptLabel,
  points: z.record(z.string().max(20), z.tuple([z.number().min(-1000).max(1000), z.number().min(-1000).max(1000)])),
  segments: z.array(z.tuple([z.string().max(20), z.string().max(20)])).max(30).optional(),
  circles: z.array(z.object({ center: z.string().max(20), r: z.number().min(0.01).max(1000), label: OptLabel })).max(10).optional(),
  angles: z.array(z.object({ vertex: z.string().max(20), a: z.string().max(20), b: z.string().max(20), label: OptLabel })).max(10).optional(),
});

export const FormulaSpecSchema = z.object({
  kind: z.literal("formula"),
  title: OptLabel,
  latex: z.string().min(1).max(2000),
});

export const IllustrationSpecSchema = z.object({
  kind: z.literal("illustration"),
  title: OptLabel,
  svg: z.string().min(1).max(60000),
});

export const DiagramSpecSchema = z.discriminatedUnion("kind", [
  FlowchartSpecSchema,
  MindmapSpecSchema,
  SequenceSpecSchema,
  ErSpecSchema,
  ClassSpecSchema,
  OrgSpecSchema,
  TimelineSpecSchema,
  GanttSpecSchema,
  KanbanSpecSchema,
  TableSpecSchema,
  TreeSpecSchema,
  GraphSpecSchema,
  VennSpecSchema,
  ConceptSpecSchema,
  MatrixSpecSchema,
  CycleSpecSchema,
  PlotSpecSchema,
  ChartSpecSchema,
  GeometrySpecSchema,
  FormulaSpecSchema,
  IllustrationSpecSchema,
]);
export type DiagramSpec = z.infer<typeof DiagramSpecSchema>;
export type DiagramKind = DiagramSpec["kind"];

export const DIAGRAM_KINDS: DiagramKind[] = [
  "flowchart", "mindmap", "sequence", "er", "class", "org", "timeline", "gantt",
  "kanban", "table", "tree", "graph", "venn", "concept", "matrix", "cycle",
  "plot", "chart", "geometry", "formula", "illustration",
];

/** Compact catalogue for model prompts. */
export const DIAGRAM_CATALOGUE = [
  'flowchart {title?, nodes:[{id,label,shape?:"start"|"process"|"decision"|"end"|"io"}], edges:[{from,to,label?}]}',
  'mindmap {title?, root, branches:[{label, items?:[string]}]}',
  'sequence {title?, actors:[string], messages:[{from:index,to:index,label}]}',
  'er {title?, entities:[{name, fields?:[string]}], relations:[{from:entityName,to:entityName,label?}]}',
  'class {title?, classes:[{name, attributes?:[string], methods?:[string]}], relations:[{from,to,label?,rel?:"association"|"inheritance"|"aggregation"}]}',
  'org {title?, root:{label, children?:[treeNode]}}',
  'timeline {title?, events:[{label, date?}]}',
  'gantt {title?, tasks:[{label, start:number, end:number, progress?:0..1}]}',
  'kanban {title?, columns:[{title, cards:[string]}]}',
  'table {title?, headers:[string], rows:[[string]]}',
  'tree {title?, root:{label, children?:[treeNode]}}',
  'graph {title?, nodes:[{id,label}], edges:[{from,to,label?}]}',
  'venn {title?, sets:[{label}]}  (2 or 3 sets)',
  'concept {title?, label?, nodes:[{id,label}], edges:[{from,to,label?}]}',
  'matrix {title?, rows:[string], cols:[string], cells:[[string]]}',
  'cycle {title?, steps:[string]}',
  'plot {title?, functions:[{expr:"2x+1", label?}], xMin, xMax, yMin?, yMax?}',
  'chart {title?, chartType:"bar"|"line"|"pie"|"scatter"|"histogram", labels?, values?, points?}',
  'geometry {title?, points:{A:[x,y]}, segments?:[[a,b]], circles?:[{center,r}], angles?:[{vertex,a,b}]}',
  'formula {title?, latex:"\\\\frac{a}{b}"}',
  'illustration {title?, svg:"<svg …>…</svg>"}',
].join("\n");

/** Recursively rewrite draft-2020-12 constructs llama.cpp's grammar builder
 *  rejects: `prefixItems` tuples -> `items` array form (older JSON Schema). */
function toLlamaCompat(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toLlamaCompat);
  if (node && typeof node === "object") {
    const rec = node as Record<string, unknown>;
    const hasPrefix = "prefixItems" in rec;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (k === "prefixItems") continue;
      // A tuple's `items: false` (no remainder) must not clobber the
      // converted tuple form — llama.cpp rejects boolean schemas.
      if (k === "items" && hasPrefix) continue;
      out[k] = toLlamaCompat(v);
    }
    if (hasPrefix) out["items"] = toLlamaCompat(rec["prefixItems"]);
    return out;
  }
  return node;
}

/** Strict JSON schema (server grammar) derived from the Zod kinds.
 *  Sub-schema `$defs` are merged to the document root: llama.cpp resolves
 *  `$ref: "#/$defs/..."` against the root only (verified live — a nested
 *  `$defs` under `anyOf[i]` returns HTTP 500). Identical defs (the recursive
 *  tree node shared by org/tree) are deduplicated. */
export const DiagramSpecJsonSchema: unknown = (() => {
  try {
    const schemas = [
      FlowchartSpecSchema, MindmapSpecSchema, SequenceSpecSchema, ErSpecSchema, ClassSpecSchema,
      OrgSpecSchema, TimelineSpecSchema, GanttSpecSchema, KanbanSpecSchema, TableSpecSchema,
      TreeSpecSchema, GraphSpecSchema, VennSpecSchema, ConceptSpecSchema, MatrixSpecSchema,
      CycleSpecSchema, PlotSpecSchema, ChartSpecSchema, GeometrySpecSchema, FormulaSpecSchema,
      IllustrationSpecSchema,
    ];
    const mergedDefs: Record<string, unknown> = {};
    const alts = schemas.map((s) => {
      const js = z.toJSONSchema(s, { unrepresentable: "any" }) as Record<string, unknown>;
      const defs = (js["$defs"] ?? {}) as Record<string, unknown>;
      for (const [name, def] of Object.entries(defs)) {
        if (!(name in mergedDefs)) mergedDefs[name] = def;
      }
      const rest = { ...js };
      delete rest["$defs"];
      delete rest["$schema"];
      return toLlamaCompat(rest);
    });
    const root: Record<string, unknown> = { anyOf: alts };
    if (Object.keys(mergedDefs).length) root["$defs"] = mergedDefs;
    return toLlamaCompat(root);
  } catch {
    return { type: "object" };
  }
})();

/* ------------------------------------------------------------------ */
/* Legacy canvas-ops migration (eval cases kept green)                 */
/* ------------------------------------------------------------------ */

export type LegacyOps = {
  title?: string;
  layout: "flowchart" | "mindmap" | "list" | "columns";
  items: { id: string; label: string; detail?: string }[];
  edges: { from: string; to: string }[];
};

/** Convert pre-Stage-4 canvas ops JSON into an equivalent DiagramSpec. */
export function opsToSpec(ops: LegacyOps): DiagramSpec {
  const title = ops.title?.trim() ? ops.title : undefined;
  if (ops.layout === "mindmap") {
    return {
      kind: "mindmap",
      title,
      root: title ?? "Center",
      branches: ops.items.map((it) => ({ id: it.id, label: it.detail ? `${it.label}: ${it.detail}` : it.label })),
    };
  }
  if (ops.layout === "columns") {
    const columns: { title: string; cards: string[] }[] = [];
    ops.items.forEach((it, i) => {
      const col = Math.floor(i / 5);
      if (!columns[col]) columns[col] = { title: `Column ${col + 1}`, cards: [] };
      columns[col].cards.push(it.detail ? `${it.label}: ${it.detail}` : it.label);
    });
    return { kind: "kanban", title, columns };
  }
  if (ops.layout === "list") {
    return {
      kind: "graph",
      title,
      nodes: ops.items.map((it) => ({ id: it.id, label: it.detail ? `${it.label}\n${it.detail}` : it.label })),
      edges: [],
    };
  }
  return {
    kind: "flowchart",
    title,
    nodes: ops.items.map((it) => ({ id: it.id, label: it.detail ? `${it.label}: ${it.detail}` : it.label, shape: "process" as const })),
    edges: ops.edges,
  };
}
