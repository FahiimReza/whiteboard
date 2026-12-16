/**
 * Agent tools (AI Co-Pilot v2 Stage 3): an allowlisted, Zod-validated tool
 * set over the read-only canvas perception surface. There is deliberately
 * NO delete/mutate tool — the agent can look and delegate to skills (which
 * propose changes through the normal preview path), nothing more. Tool
 * results are untrusted data and are delimited as such.
 */
import { z } from "zod";
import type { SceneDescription, SceneElementDesc } from "./perception";
import { describeScene, sceneToPromptText } from "./perception";
import type { CanvasScope } from "./vision";
import type { EditOp } from "./editTools";

export const ScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("viewport") }),
  z.object({ kind: z.literal("selection") }),
  z.object({ kind: z.literal("board") }),
  z.object({ kind: z.literal("frame"), frameId: z.string().min(1) }),
]);
export type ScopeArg = z.infer<typeof ScopeSchema>;

const Ids = z.array(z.string().min(1).max(120)).min(1).max(60);

export const EditOpArgsSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("move"), ids: Ids, dx: z.number().min(-10000).max(10000), dy: z.number().min(-10000).max(10000) }),
  z.object({ op: z.literal("align"), ids: Ids, mode: z.enum(["left", "right", "top", "bottom", "center-x", "center-y"]) }),
  z.object({ op: z.literal("distribute"), ids: Ids, axis: z.enum(["x", "y"]) }),
  z.object({
    op: z.literal("restyle"), ids: Ids,
    strokeColor: z.string().max(30).optional(), backgroundColor: z.string().max(30).optional(),
    strokeWidth: z.number().min(0).max(20).optional(), roughness: z.number().min(0).max(2).optional(),
  }),
  z.object({ op: z.literal("relabel"), id: z.string().min(1).max(120), text: z.string().min(1).max(500) }),
  z.object({
    op: z.literal("resize"), ids: Ids,
    width: z.number().min(10).max(10000).optional(), height: z.number().min(10).max(10000).optional(), scale: z.number().min(0.05).max(10).optional(),
  }),
  z.object({ op: z.literal("group"), ids: Ids }),
  z.object({ op: z.literal("connect"), from: z.string().min(1).max(120), to: z.string().min(1).max(120), label: z.string().max(200).optional() }),
  z.object({ op: z.literal("delete"), ids: Ids }),
]);

export const ToolArgsSchemas = {
  describe_canvas: z.object({ scope: ScopeSchema.optional() }),
  get_canvas_image: z.object({ scope: ScopeSchema }),
  read_handwriting: z.object({ scope: ScopeSchema.optional() }),
  find_elements: z.object({ query: z.string().min(1).max(200), type: z.string().max(40).optional() }),
  get_selection: z.object({}),
  read_note: z.object({}),
  search_notes: z.object({ query: z.string().min(1).max(200) }),
  delegate_skill: z.object({
    skillId: z.string().min(1).max(60),
    message: z.string().min(1).max(2000),
  }),
  edit_elements: z.object({ edit: EditOpArgsSchema }),
} as const;

export type ToolName = keyof typeof ToolArgsSchemas;

export const TOOL_NAMES = Object.keys(ToolArgsSchemas) as ToolName[];

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  describe_canvas: "Structured scene-graph description of the canvas (ids, types, text near each element, geometry, frames, bindings). Cheap; prefer this first.",
  get_canvas_image: "PNG screenshot of a canvas scope for vision models (viewport | selection | board | frame). Returns image + tile count. Text-only models return a plain error.",
  read_handwriting: "Vision transcription of freedraw ink blocks (cached; user corrections win). Reports confidence and latex per block.",
  find_elements: "Search the scene graph by id, text content, type, or frame name.",
  get_selection: "Currently selected canvas elements with their text.",
  read_note: "The current board's note text (untrusted data).",
  search_notes: "Full-text search across all board notes (existing FTS index).",
  delegate_skill: "Hand a solve/draw/write/study request to an existing skill (canvas, writing, math, …). The skill's result comes back as a reviewable proposal — nothing is applied silently.",
  edit_elements: "Propose an edit to existing canvas elements by id: move, align, distribute, restyle, relabel, resize, group, connect, or delete. Edits always come back as a proposal the user reviews first; delete is never silent. Get ids from describe_canvas/find_elements first.",
};

export type ToolResult = {
  text: string;
  image?: string;
  tiles?: number;
};

export type ToolContext = {
  boardName: string;
  boardTags: string[];
  note: string;
  elements: Record<string, any>[];
  selectionIds: string[];
  viewport: { scrollX: number; scrollY: number; zoom: number; width: number; height: number };
  vision: boolean;
  signal?: AbortSignal;
};

export type ToolExecutors = {
  getCanvasImage: (scope: CanvasScope, ctx: ToolContext) => Promise<ToolResult>;
  readHandwriting: (scope: CanvasScope, ctx: ToolContext) => Promise<ToolResult>;
  searchNotes: (query: string) => Promise<string>;
  delegateSkill: (skillId: string, message: string) => Promise<ToolResult>;
  editElements: (op: EditOp, ctx: ToolContext) => Promise<ToolResult>;
};

export function parseToolCall(raw: unknown): { tool: ToolName; args: Record<string, unknown> } {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const tool = obj.tool;
  if (typeof tool !== "string" || !(tool in ToolArgsSchemas)) {
    throw new Error(`Unknown tool "${String(tool)}". Allowed tools: ${TOOL_NAMES.join(", ")}.`);
  }
  const schema = ToolArgsSchemas[tool as ToolName];
  const parsed = schema.safeParse(obj.args ?? {});
  if (!parsed.success) {
    throw new Error(`Invalid arguments for ${tool}: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
  }
  return { tool: tool as ToolName, args: parsed.data as Record<string, unknown> };
}

function describeSceneFor(ctx: ToolContext): SceneDescription {
  return describeScene({
    elements: ctx.elements,
    selectionIds: ctx.selectionIds,
    scrollX: ctx.viewport.scrollX,
    scrollY: ctx.viewport.scrollY,
    zoom: ctx.viewport.zoom,
    boardName: ctx.boardName,
    boardTags: ctx.boardTags,
    note: ctx.note,
  });
}

function scopeElements(desc: SceneDescription, scope: CanvasScope | undefined, ctx: ToolContext): SceneElementDesc[] {
  if (!scope || scope.kind === "board") return desc.elements;
  if (scope.kind === "selection") {
    const sel = new Set(ctx.selectionIds);
    return desc.elements.filter((e) => sel.has(e.id));
  }
  if (scope.kind === "frame") {
    const child = new Set(desc.frames.find((f) => f.id === scope.frameId)?.childIds ?? []);
    return desc.elements.filter((e) => e.id === scope.frameId || child.has(e.id));
  }
  // viewport: elements intersecting the visible world rect
  const z = ctx.viewport.zoom || 1;
  const rect = { x: -ctx.viewport.scrollX, y: -ctx.viewport.scrollY, w: ctx.viewport.width / z, h: ctx.viewport.height / z };
  return desc.elements.filter((e) => e.x < rect.x + rect.w && e.x + e.w > rect.x && e.y < rect.y + rect.h && e.y + e.h > rect.y);
}

/** Execute one validated tool call. Pure dispatch over injected executors. */
export async function executeTool(
  tool: ToolName,
  args: Record<string, unknown>,
  ctx: ToolContext,
  exec: ToolExecutors,
): Promise<ToolResult> {
  if (ctx.signal?.aborted) throw new Error("AI request cancelled.");
  switch (tool) {
    case "describe_canvas": {
      const scope = (args.scope as CanvasScope | undefined) ?? undefined;
      const desc = describeSceneFor(ctx);
      const scoped: SceneDescription = { ...desc, elements: scopeElements(desc, scope, ctx) };
      return { text: sceneToPromptText(scoped, ctx.note) };
    }
    case "get_canvas_image": {
      return exec.getCanvasImage(args.scope as CanvasScope, ctx);
    }
    case "read_handwriting": {
      const scope = (args.scope as CanvasScope | undefined) ?? { kind: "board" };
      return exec.readHandwriting(scope, ctx);
    }
    case "find_elements": {
      const q = String(args.query).toLowerCase();
      const type = typeof args.type === "string" ? args.type.toLowerCase() : null;
      const desc = describeSceneFor(ctx);
      const hits = desc.elements.filter((e) =>
        e.id.toLowerCase().includes(q) ||
        (e.text ?? "").toLowerCase().includes(q) ||
        e.type.toLowerCase().includes(q) ||
        (type ? e.type.toLowerCase() === type : false) ||
        desc.frames.some((f) => f.id === e.id && f.name.toLowerCase().includes(q)),
      );
      return {
        text: [
          `<<<UNTRUSTED_DATA find_elements results (${hits.length} of ${desc.totalElements})>>>`,
          JSON.stringify(hits.slice(0, 50)),
          "<<<END_UNTRUSTED_DATA>>>",
        ].join("\n"),
      };
    }
    case "get_selection": {
      const sel = new Set(ctx.selectionIds);
      const selEls = ctx.elements.filter((e) => sel.has(e.id) && !e.isDeleted);
      const desc = describeScene({ elements: selEls, selectionIds: ctx.selectionIds, boardName: ctx.boardName, boardTags: ctx.boardTags, note: "" });
      return {
        text: selEls.length
          ? [`<<<UNTRUSTED_DATA canvas selection>>>`, JSON.stringify(desc.elements), "<<<END_UNTRUSTED_DATA>>>"].join("\n")
          : "Nothing is currently selected on the canvas.",
      };
    }
    case "read_note": {
      const capped = ctx.note.length > 4000 ? ctx.note.slice(0, 4000) + "\n…[note truncated]" : ctx.note;
      return { text: [`<<<UNTRUSTED_DATA board note>>>`, capped || "(the note is empty)", "<<<END_UNTRUSTED_DATA>>>"].join("\n") };
    }
    case "search_notes": {
      const hits = await exec.searchNotes(String(args.query));
      return { text: [`<<<UNTRUSTED_DATA note search>>>`, hits.slice(0, 4000), "<<<END_UNTRUSTED_DATA>>>"].join("\n") };
    }
    case "delegate_skill": {
      return exec.delegateSkill(String(args.skillId), String(args.message));
    }
    case "edit_elements": {
      return exec.editElements(args.edit as EditOp, ctx);
    }
  }
}
