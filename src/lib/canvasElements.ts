/**
 * Pure builders for Excalidraw skeleton elements.
 * No Excalidraw imports here so every builder is unit-testable in vitest;
 * App.tsx converts skeletons with `convertToExcalidrawElements`.
 */

export type AnyEl = Record<string, any>;

export function sanitizeId(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

/** Copy of `elements` with strokeWidth replaced on the selected (non-deleted) ids. */
export function applyStrokeWidthToElements(
  elements: AnyEl[],
  selectedIds: ReadonlySet<string>,
  strokeWidth: number,
): AnyEl[] {
  if (selectedIds.size === 0) return elements;
  return elements.map((el) =>
    selectedIds.has(el.id) && !el.isDeleted ? { ...el, strokeWidth } : el,
  );
}

export function stickySkeleton(x: number, y: number, text: string, id: string, backgroundColor = "#fff3bf"): AnyEl {
  return {
    type: "rectangle",
    id,
    x,
    y,
    width: 200,
    height: 120,
    backgroundColor,
    strokeColor: "#eab308",
    roughness: 1,
    label: { text },
  };
}

export function frameSkeleton(x: number, y: number, width: number, height: number, name: string, id: string): AnyEl {
  // Excalidraw's convertToExcalidrawElements iterates frame.children (ids of
  // grouped elements) — it must always be an array, even when empty.
  return { type: "frame", id, x, y, width, height, name, children: [] as string[] };
}

export type Rect = { id: string; x: number; y: number; width: number; height: number };

/** Arrow skeleton bound to both endpoint ids, so Excalidraw keeps it
 * attached (and reroutes it) when either shape is dragged. */
export function boundArrowSkeleton(from: Rect, to: Rect, id: string): AnyEl {
  const sx = from.x + from.width;
  const sy = from.y + from.height / 2;
  const ex = to.x;
  const ey = to.y + to.height / 2;
  return {
    type: "arrow",
    id,
    x: sx,
    y: sy,
    points: [
      [0, 0],
      [ex - sx, ey - sy],
    ],
    startBinding: { elementId: from.id, focus: 0, gap: 1 },
    endBinding: { elementId: to.id, focus: 0, gap: 1 },
    endArrowhead: "arrow",
    strokeColor: "#1e1e1e",
  };
}

/** convertToExcalidrawElements drops arrow start/end bindings (verified live:
 *  bindings survive storage round-trips but not conversion). Re-attach them
 *  from the source skeletons by id; call before linkBoundElements. */
export function restoreArrowBindings<T extends AnyEl>(converted: T[], skeletons: AnyEl[]): T[] {
  const want = new Map<string, AnyEl>();
  for (const s of skeletons) if (s.type === "arrow") want.set(s.id, s);
  const ids = new Set(converted.map((e) => e.id));
  for (const el of converted) {
    if (el.type !== "arrow") continue;
    const src = want.get(el.id);
    if (!src) continue;
    const sb = src.startBinding as { elementId?: string } | undefined;
    const eb = src.endBinding as { elementId?: string } | undefined;
    if (sb?.elementId && ids.has(sb.elementId)) (el as AnyEl).startBinding = sb;
    if (eb?.elementId && ids.has(eb.elementId)) (el as AnyEl).endBinding = eb;
  }
  return converted;
}

/** Post-process converted elements: register each bound arrow in the
 *  `boundElements` of its endpoints (Excalidraw needs both sides set). */
export function linkBoundElements<T extends AnyEl>(elements: T[]): T[] {
  const byId = new Map<string, AnyEl>();
  for (const el of elements) byId.set(el.id, el);
  const add = (targetId: string | undefined, arrowId: string) => {
    if (!targetId) return;
    const target = byId.get(targetId);
    if (!target) return;
    const bound: AnyEl[] = Array.isArray(target.boundElements) ? target.boundElements : [];
    if (!bound.some((b) => b.id === arrowId)) bound.push({ type: "arrow", id: arrowId });
    target.boundElements = bound;
  };
  for (const el of elements) {
    if (el.type !== "arrow") continue;
    add(el.startBinding?.elementId, el.id);
    add(el.endBinding?.elementId, el.id);
  }
  return elements;
}

export function rectSkeleton(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  extra: AnyEl = {},
): AnyEl {
  return { type: "rectangle", id, x, y, width, height, label: { text: label }, ...extra };
}

export function ellipseSkeleton(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  extra: AnyEl = {},
): AnyEl {
  return { type: "ellipse", id, x, y, width, height, label: { text: label }, ...extra };
}

export function diamondSkeleton(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  extra: AnyEl = {},
): AnyEl {
  return { type: "diamond", id, x, y, width, height, label: { text: label }, ...extra };
}

/** Straight 2-point line skeleton (points relative to x/y). */
export function lineSkeleton(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  extra: AnyEl = {},
): AnyEl {
  return {
    type: "line",
    id,
    x: x1,
    y: y1,
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
    points: [
      [0, 0],
      [x2 - x1, y2 - y1],
    ],
    ...extra,
  };
}

/** Freedraw skeleton from absolute points (stored relative to min corner). */
export function freedrawSkeleton(id: string, points: [number, number][], extra: AnyEl = {}): AnyEl {
  if (!points.length) return { type: "freedraw", id, x: 0, y: 0, width: 0, height: 0, points: [], ...extra };
  const minX = Math.min(...points.map((p) => p[0]));
  const minY = Math.min(...points.map((p) => p[1]));
  const maxX = Math.max(...points.map((p) => p[0]));
  const maxY = Math.max(...points.map((p) => p[1]));
  return {
    type: "freedraw",
    id,
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
    points: points.map(([x, y]) => [x - minX, y - minY] as [number, number]),
    pressures: [],
    simulatePressure: true,
    ...extra,
  };
}

/** Image skeleton referencing a BinaryFileData registered via ProposedChange.files. */
export function imageSkeleton(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fileId: string,
  extra: AnyEl = {},
): AnyEl {
  return { type: "image", id, x, y, width, height, fileId, status: "saved", scale: [1, 1], ...extra };
}

/** Translate skeletons by (dx,dy): shifts x/y only (points stay relative). */
export function translateElements(elements: AnyEl[], dx: number, dy: number): AnyEl[] {
  if (!dx && !dy) return elements;
  return elements.map((el) => {
    if (typeof el.x !== "number" || typeof el.y !== "number") return el;
    return { ...el, x: el.x + dx, y: el.y + dy };
  });
}

/** Axis-aligned bbox of skeleton elements (points-aware for line/freedraw/arrow). */
export function elementsBBox(elements: AnyEl[]): { x: number; y: number; w: number; h: number } | null {
  const live = elements.filter((e) => e && !e.isDeleted && typeof e.x === "number");
  if (!live.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const el of live) {
    let ex1 = el.x, ey1 = el.y, ex2 = el.x + (el.width ?? 0), ey2 = el.y + (el.height ?? 0);
    if (Array.isArray(el.points) && el.points.length) {
      const xs = el.points.map((p: any) => el.x + (Array.isArray(p) ? p[0] : 0));
      const ys = el.points.map((p: any) => el.y + (Array.isArray(p) ? p[1] : 0));
      ex1 = Math.min(...xs); ex2 = Math.max(...xs);
      ey1 = Math.min(...ys); ey2 = Math.max(...ys);
    }
    x1 = Math.min(x1, ex1); y1 = Math.min(y1, ey1);
    x2 = Math.max(x2, ex2); y2 = Math.max(y2, ey2);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export type TemplateId = "brainstorm" | "flowchart" | "kanban" | "retro" | "mindmap";

export const TEMPLATE_IDS: TemplateId[] = ["brainstorm", "flowchart", "kanban", "retro", "mindmap"];

export const TEMPLATE_LABELS: Record<TemplateId, string> = {
  brainstorm: "Brainstorm",
  flowchart: "Flowchart",
  kanban: "Kanban",
  retro: "Retrospective",
  mindmap: "Mind Map",
};

function column(
  skeletons: AnyEl[],
  prefix: string,
  x: number,
  title: string,
  cards: string[],
  color: string,
): void {
  skeletons.push(rectSkeleton(`${prefix}-col`, x, 140, 260, 420, "", { backgroundColor: "#f8f9fa", strokeColor: "#adb5bd" }));
  skeletons.push({ type: "text", id: `${prefix}-title`, x: x + 16, y: 152, text: title, fontSize: 22 });
  cards.forEach((card, i) => {
    skeletons.push(stickySkeleton(x + 24, 200 + i * 140, card, `${prefix}-card-${i}`, color));
  });
}

/** Skeleton elements for each template, laid out inside one named frame so
 * Presentation mode (#6) can step to it. Ids are stable/prefixed so
 * `convertToExcalidrawElements(..., { regenerateIds: false })` keeps the
 * bound-arrow references intact. */
export function templateSkeletons(template: TemplateId, uid: string): AnyEl[] {
  const p = (name: string) => `${template}-${uid}-${name}`;
  const out: AnyEl[] = [];
  if (template === "brainstorm") {
    out.push(frameSkeleton(0, 0, 1000, 640, "Brainstorm", p("frame")));
    out.push({ type: "text", id: p("title"), x: 40, y: 32, text: "Brainstorm", fontSize: 32 });
    const ideas = ["Idea 1", "Idea 2", "Idea 3", "Idea 4", "Idea 5", "Idea 6"];
    ideas.forEach((idea, i) => {
      out.push(stickySkeleton(48 + (i % 3) * 320, 110 + Math.floor(i / 3) * 220, idea, p(`sticky-${i}`)));
    });
    return out;
  }
  if (template === "kanban") {
    out.push(frameSkeleton(0, 0, 1020, 640, "Kanban", p("frame")));
    out.push({ type: "text", id: p("title"), x: 40, y: 32, text: "Kanban", fontSize: 32 });
    column(out, p("todo"), 40, "To Do", ["Task A", "Task B"], "#d3f9d8");
    column(out, p("doing"), 380, "Doing", ["Task C"], "#fff3bf");
    column(out, p("done"), 720, "Done", ["Task D"], "#dbe4ff");
    // trim last column width so it stays inside the frame
    return out;
  }
  if (template === "retro") {
    out.push(frameSkeleton(0, 0, 1020, 640, "Retrospective", p("frame")));
    out.push({ type: "text", id: p("title"), x: 40, y: 32, text: "Retrospective", fontSize: 32 });
    column(out, p("well"), 40, "Went well", ["Shipped on time"], "#d3f9d8");
    column(out, p("improve"), 380, "To improve", ["More testing"], "#ffe3e3");
    column(out, p("actions"), 720, "Actions", ["Write a checklist"], "#dbe4ff");
    return out;
  }
  if (template === "flowchart") {
    out.push(frameSkeleton(0, 0, 1000, 640, "Flowchart", p("frame")));
    const nodes: Rect[] = [
      { id: p("start"), x: 60, y: 240, width: 200, height: 80 },
      { id: p("process"), x: 380, y: 240, width: 220, height: 80 },
      { id: p("decision"), x: 720, y: 220, width: 200, height: 120 },
      { id: p("end"), x: 720, y: 460, width: 200, height: 80 },
    ];
    const labels: Record<string, string> = {
      [p("start")]: "Start",
      [p("process")]: "Process",
      [p("decision")]: "Decision?",
      [p("end")]: "End",
    };
    for (const n of nodes) {
      const type = n.id.endsWith("decision") ? "diamond" : n.id.endsWith("start") || n.id.endsWith("end") ? "ellipse" : "rectangle";
      out.push({ type, id: n.id, x: n.x, y: n.y, width: n.width, height: n.height, label: { text: labels[n.id] } });
    }
    const by = (id: string) => nodes.find((n) => n.id === id)!;
    out.push(boundArrowSkeleton(by(p("start")), by(p("process")), p("a1")));
    out.push(boundArrowSkeleton(by(p("process")), by(p("decision")), p("a2")));
    out.push({
      type: "arrow",
      id: p("a3"),
      x: by(p("decision")).x + 100,
      y: by(p("decision")).y + 120,
      points: [
        [0, 0],
        [0, 120],
      ],
      startBinding: { elementId: p("decision"), focus: 0, gap: 1 },
      endBinding: { elementId: p("end"), focus: 0, gap: 1 },
      endArrowhead: "arrow",
      strokeColor: "#1e1e1e",
    });
    return out;
  }
  // mindmap
  out.push(frameSkeleton(0, 0, 1000, 640, "Mind Map", p("frame")));
  const center: Rect = { id: p("center"), x: 400, y: 270, width: 200, height: 100 };
  out.push({ type: "ellipse", id: center.id, x: center.x, y: center.y, width: center.width, height: center.height, backgroundColor: "#dbe4ff", label: { text: "Topic" } });
  const branches = [
    { label: "Branch A", x: 80, y: 80 },
    { label: "Branch B", x: 720, y: 80 },
    { label: "Branch C", x: 80, y: 460 },
    { label: "Branch D", x: 720, y: 460 },
  ];
  branches.forEach((b, i) => {
    const r: Rect = { id: p(`branch-${i}`), x: b.x, y: b.y, width: 200, height: 90 };
    out.push({ type: "rectangle", id: r.id, x: r.x, y: r.y, width: r.width, height: r.height, backgroundColor: "#fff3bf", label: { text: b.label } });
    out.push(boundArrowSkeleton(center, r, p(`arrow-${i}`)));
  });
  return out;
}

export type StepBox = { frameId: string | null; name: string; x: number; y: number; width: number; height: number };

/** Presentation steps: one per frame (reading order), else one bounding-box step. */
export function presentationSteps(elements: AnyEl[]): StepBox[] {
  const live = elements.filter((e) => !e.isDeleted && typeof e.x === "number");
  const frames = live
    .filter((e) => e.type === "frame")
    .sort((a, b) => (a.y - b.y) || (a.x - b.x))
    .map((f) => ({
      frameId: String(f.id),
      name: typeof f.name === "string" && f.name ? f.name : "Frame",
      x: f.x,
      y: f.y,
      width: f.width || 800,
      height: f.height || 600,
    }));
  if (frames.length) return frames;
  if (!live.length) return [{ frameId: null, name: "Board", x: 0, y: 0, width: 1000, height: 700 }];
  const minX = Math.min(...live.map((e) => e.x));
  const minY = Math.min(...live.map((e) => e.y));
  const maxX = Math.max(...live.map((e) => e.x + (e.width || 100)));
  const maxY = Math.max(...live.map((e) => e.y + (e.height || 100)));
  return [{ frameId: null, name: "Board", x: minX, y: minY, width: maxX - minX, height: maxY - minY }];
}

/** Serialize canvas for SQLite. MUST include `files` (embedded images):
 * persisting only elements silently drops pasted/dragged images on reload. */
export function serializeCanvas(elements: unknown, files?: unknown): string {
  return JSON.stringify({ elements, ...(files ? { files } : {}) });
}

export function parseCanvas(json: string | null | undefined): { elements: AnyEl[]; files: AnyEl | undefined } {
  if (!json) return { elements: [], files: undefined };
  try {
    const raw = JSON.parse(json);
    return {
      elements: Array.isArray(raw?.elements) ? raw.elements : [],
      files: raw?.files && typeof raw.files === "object" ? raw.files : undefined,
    };
  } catch {
    return { elements: [], files: undefined };
  }
}

let uidCounter = 0;
export function nextUid(): string {
  uidCounter += 1;
  return `${Date.now().toString(36)}${uidCounter.toString(36)}`;
}
