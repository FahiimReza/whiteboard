/**
 * DiagramSpec → Excalidraw skeletons (AI Co-Pilot v2 Stage 4): palette +
 * typography rules (labels ≥14, titles 20/28, clean roughness 0 default,
 * hand-drawn toggle = roughness 1), bound arrows via the existing
 * skeleton helpers, optional title frame whose `children` are the primary
 * shape ids (Excalidraw's converter pulls bound arrows along).
 */
import {
  boundArrowSkeleton,
  ellipseSkeleton,
  elementsBBox,
  frameSkeleton,
  freedrawSkeleton,
  imageSkeleton,
  lineSkeleton,
  nextUid,
  rectSkeleton,
  sanitizeId,
  type AnyEl,
  type Rect,
} from "@/lib/canvasElements";
import {
  layoutCycle,
  layoutDagre,
  layoutGantt,
  layoutKanban,
  layoutSequence,
  layoutTable,
  layoutTimeline,
  layoutTree,
  layoutVenn,
  measureLabel,
  unionBBox,
  wrapLabel,
  type BBox,
} from "./layout";
import { renderChart, renderPlot } from "./plots";
import { renderGeometry } from "./geometry";
import { formulaElements, type FormulaRenderer } from "./formula";
import { sanitizeSvg } from "./sanitizeSvg";
import type { DiagramSpec } from "./types";

export const PALETTE = ["#dbe4ff", "#fff3bf", "#d3f9d8", "#ffe3e3", "#e5dbff", "#c5f6fa", "#ffe8cc", "#e7f5ff"];
export const INK = "#212529";

export type RenderOpts = {
  origin?: { x: number; y: number };
  handDrawn?: boolean;
  spacing?: number;
  prefix?: string;
  formulaRender?: FormulaRenderer;
};

export type RenderResult = {
  elements: AnyEl[];
  files?: Record<string, unknown>;
  bbox: BBox;
  nodes: number;
  edges: number;
  droppedEdges: number;
};

const MAX_LABEL = 120;

function cleanLabel(label: string): string {
  const t = String(label).trim().slice(0, MAX_LABEL);
  return wrapLabel(t, 34);
}

class Builder {
  elements: AnyEl[] = [];
  primaryIds: string[] = [];
  droppedEdges = 0;
  keptEdges = 0;
  private seenEdges = new Set<string>();
  constructor(
    readonly prefix: string,
    readonly ox: number,
    readonly oy: number,
    readonly rough: number,
    readonly spacing: number,
  ) {}

  shape(type: "rectangle" | "ellipse" | "diamond", id: string, x: number, y: number, w: number, h: number, label: string, extra: AnyEl = {}): Rect {
    const el = {
      type, id, x: this.ox + x, y: this.oy + y, width: w, height: h,
      label: { text: label, fontSize: 16 },
      strokeColor: INK, roughness: this.rough, ...extra,
    };
    this.elements.push(el);
    this.primaryIds.push(id);
    return { id, x: this.ox + x, y: this.oy + y, width: w, height: h };
  }

  text(id: string, x: number, y: number, text: string, fontSize = 16, extra: AnyEl = {}): void {
    this.elements.push({ type: "text", id, x: this.ox + x, y: this.oy + y, text, fontSize, ...extra });
  }

  arrow(from: Rect, to: Rect, label?: string): void {
    const key = `${from.id}->${to.id}`;
    const rev = `${to.id}->${from.id}`;
    if (!from.id || !to.id || from.id === to.id || this.seenEdges.has(key) || this.seenEdges.has(rev)) {
      this.droppedEdges++;
      return;
    }
    this.seenEdges.add(key);
    this.keptEdges++;
    const id = `${this.prefix}-arrow-${this.keptEdges}`;
    this.elements.push({ ...boundArrowSkeleton(from, to, id), roughness: this.rough, strokeColor: INK });
    if (label) {
      const mx = (from.x + from.width + to.x) / 2;
      const my = (from.y + from.height / 2 + to.y + to.height / 2) / 2;
      this.text(`${id}-label`, mx - 30, my - 24, cleanLabel(label), 14, { strokeColor: "#495057" });
    }
  }

  line(id: string, x1: number, y1: number, x2: number, y2: number, extra: AnyEl = {}): void {
    this.elements.push(lineSkeleton(id, this.ox + x1, this.oy + y1, this.ox + x2, this.oy + y2, { strokeColor: INK, roughness: this.rough, ...extra }));
  }

  finish(title?: string): RenderResult {
    let bbox = elementsBBox(this.elements) ?? { x: this.ox, y: this.oy, w: 0, h: 0 };
    if (title) {
      const pad = 28;
      const frame = frameSkeleton(bbox.x - pad, bbox.y - pad, bbox.w + pad * 2, bbox.h + pad * 2, title, `${this.prefix}-frame`);
      frame.children = [...this.primaryIds];
      this.elements.unshift(frame);
      bbox = { x: bbox.x - pad, y: bbox.y - pad, w: bbox.w + pad * 2, h: bbox.h + pad * 2 };
    }
    return {
      elements: this.elements,
      bbox,
      nodes: this.primaryIds.length,
      edges: this.keptEdges,
      droppedEdges: this.droppedEdges,
    };
  }
}

function basis(opts: RenderOpts): { prefix: string; ox: number; oy: number; rough: number; spacing: number } {
  return {
    prefix: opts.prefix ?? `dg-${nextUid()}`,
    ox: opts.origin?.x ?? 100,
    oy: opts.origin?.y ?? 100,
    rough: opts.handDrawn ? 1 : 0,
    spacing: opts.spacing ?? 1,
  };
}

function renderGraphLike(
  spec: Extract<DiagramSpec, { kind: "flowchart" | "graph" | "concept" | "er" | "class" }>,
  opts: RenderOpts,
): RenderResult {
  const { prefix, ox, oy, rough, spacing } = basis(opts);
  const b = new Builder(prefix, ox, oy, rough, spacing);
  const title = spec.title;

  type N = { id: string; label: string; shape?: string };
  let nodes: N[];
  let edges: { from: string; to: string; label?: string }[];
  if (spec.kind === "er") {
    nodes = spec.entities.map((e) => ({
      id: sanitizeId(e.name, "entity"),
      label: [e.name, ...(e.fields ?? []).map((f) => `• ${f}`)].join("\n"),
    }));
    edges = spec.relations;
  } else if (spec.kind === "class") {
    nodes = spec.classes.map((c) => ({
      id: sanitizeId(c.name, "class"),
      label: [c.name, "───", ...(c.attributes ?? []), ...(c.methods ?? []).length ? ["───", ...(c.methods ?? [])] : []].join("\n"),
    }));
    edges = spec.relations;
  } else {
    nodes = spec.nodes;
    edges = spec.edges;
  }

  const boxes = layoutDagre(nodes, edges, { spacing, rankdir: "TB" });
  const rects = new Map<string, Rect>();
  nodes.forEach((n, i) => {
    const box = boxes.get(n.id);
    if (!box) return;
    const shape = (n as { shape?: string }).shape;
    const type = shape === "start" || shape === "end" ? "ellipse" : shape === "decision" ? "diamond" : "rectangle";
    const fill = type === "ellipse" ? "#d3f9d8" : type === "diamond" ? "#fff3bf" : PALETTE[i % PALETTE.length];
    const r = b.shape(type, `${prefix}-${sanitizeId(n.id, `n${i}`)}`, box.x, box.y, box.w, box.h, cleanLabel(n.label), {
      backgroundColor: fill,
    });
    rects.set(n.id, r);
  });
  const idMap = new Map<string, string>();
  nodes.forEach((n, i) => idMap.set(n.id, `${prefix}-${sanitizeId(n.id, `n${i}`)}`));
  // Builder.arrow keys on element ids; translate via rects keyed by spec id.
  const seen = new Set<string>();
  void seen;
  for (const e of edges) {
    const from = rects.get(e.from);
    const to = rects.get(e.to);
    if (!from || !to) {
      b.droppedEdges++;
      continue;
    }
    b.arrow(from, to, e.label);
  }
  return b.finish(spec.kind === "concept" ? (spec.label ?? title) : title);
}

function renderMindmapLike(spec: Extract<DiagramSpec, { kind: "mindmap" | "tree" | "org" }>, opts: RenderOpts): RenderResult {
  const { prefix, ox, oy, rough, spacing } = basis(opts);
  const b = new Builder(prefix, ox, oy, rough, spacing);
  const rootData =
    spec.kind === "mindmap"
      ? { label: spec.root, children: spec.branches.map((br) => ({ label: br.label, children: (br.items ?? []).map((it) => ({ label: it })) })) }
      : spec.root;
  const entries = layoutTree(rootData, { spacing });
  const rectByEntry = new Map<string, Rect>();
  for (const e of entries) {
    const id = `${prefix}-${e.id.replace(/\./g, "-")}`;
    const fill = e.depth === 0 ? "#dbe4ff" : PALETTE[(e.depth + 1) % PALETTE.length];
    const type = e.depth === 0 ? "ellipse" : "rectangle";
    const r = b.shape(type as "ellipse" | "rectangle", id, e.box.x, e.box.y, e.box.w, e.box.h, cleanLabel(e.label), { backgroundColor: fill });
    rectByEntry.set(e.id, r);
  }
  for (const e of entries) {
    if (!e.parentId) continue;
    const from = rectByEntry.get(e.parentId);
    const to = rectByEntry.get(e.id);
    if (from && to) b.arrow(from, to);
  }
  return b.finish(spec.kind === "mindmap" ? spec.title : spec.title);
}

function renderSequence(spec: Extract<DiagramSpec, { kind: "sequence" }>, opts: RenderOpts): RenderResult {
  const { prefix, ox, oy, rough, spacing } = basis(opts);
  const b = new Builder(prefix, ox, oy, rough, spacing);
  const lay = layoutSequence(spec, { spacing });
  const centers = lay.actors.map((a) => a.x + a.w / 2);
  spec.actors.forEach((name, i) => {
    const a = lay.actors[i];
    b.shape("rectangle", `${prefix}-actor-${i}`, a.x, a.y, a.w, a.h, cleanLabel(name), { backgroundColor: PALETTE[i % PALETTE.length] });
    b.line(`${prefix}-life-${i}`, centers[i], a.y + a.h, centers[i], lay.height - 16, { strokeColor: "#adb5bd", strokeWidth: 1 });
  });
  lay.messages.forEach((m, i) => {
    const y = m.y;
    const x1 = centers[m.fromIdx] ?? 0;
    const x2 = centers[m.toIdx] ?? 0;
    const id = `${prefix}-msg-${i}`;
    b.text(`${id}-label`, Math.min(x1, x2) - 10, y - 26, cleanLabel(m.label), 15);
    if (m.fromIdx === m.toIdx) {
      const pts: [number, number][] = [
        [ox + x1, oy + y],
        [ox + x1 + 44, oy + y],
        [ox + x1 + 44, oy + y + 36],
        [ox + x1, oy + y + 36],
      ];
      b.elements.push(freedrawSkeleton(id, pts, { strokeColor: INK, roughness: rough, endArrowhead: undefined }));
    } else {
      const from: Rect = { id: `tmp-from-${i}`, x: ox + Math.min(x1, x2), y: oy + y, width: Math.abs(x2 - x1), height: 0 };
      const to: Rect = { id: `tmp-to-${i}`, x: ox + Math.max(x1, x2), y: oy + y, width: 0, height: 0 };
      void from; void to;
      b.elements.push({
        type: "arrow", id, x: ox + x1, y: oy + y,
        points: [[0, 0], [x2 - x1, 0]],
        endArrowhead: "arrow", strokeColor: INK, roughness: rough, strokeWidth: 2,
      });
    }
  });
  return b.finish(spec.title);
}

function renderTimeline(spec: Extract<DiagramSpec, { kind: "timeline" }>, opts: RenderOpts): RenderResult {
  const { prefix, ox, oy, rough, spacing } = basis(opts);
  const b = new Builder(prefix, ox, oy, rough, spacing);
  const lay = layoutTimeline(spec, { spacing });
  b.line(`${prefix}-axis`, -30, lay.y, lay.width + 30, lay.y, { strokeWidth: 2 });
  lay.events.forEach((ev, i) => {
    const src = spec.events[i];
    const label = src.date ? `${src.date}\n${src.label}` : src.label;
    const r = b.shape("rectangle", `${prefix}-ev-${i}`, ev.x, ev.y, ev.w, ev.h, cleanLabel(label), { backgroundColor: PALETTE[i % PALETTE.length] });
    const cx = ev.x + ev.w / 2;
    const cy = ev.y + ev.h / 2;
    b.line(`${prefix}-tick-${i}`, cx, cy, cx, lay.y, { strokeColor: "#868e96", strokeWidth: 1 });
    void r;
  });
  return b.finish(spec.title);
}

function renderGantt(spec: Extract<DiagramSpec, { kind: "gantt" }>, opts: RenderOpts): RenderResult {
  const { prefix, ox, oy, rough, spacing } = basis(opts);
  const b = new Builder(prefix, ox, oy, rough, spacing);
  const lay = layoutGantt(spec, { spacing });
  lay.rows.forEach((row, i) => {
    b.text(`${prefix}-label-${i}`, 0, row.y + row.h / 2 - 10, cleanLabel(row.label), 15);
    b.shape("rectangle", `${prefix}-bar-${i}`, row.x, row.y, row.w, row.h, "", { backgroundColor: PALETTE[i % PALETTE.length], fillStyle: "solid" });
    if (row.progress != null && row.progress > 0) {
      b.elements.push(rectSkeleton(`${prefix}-prog-${i}`, ox + row.x, oy + row.y, Math.max(2, row.w * row.progress), row.h, "", {
        backgroundColor: "#212529", fillStyle: "solid", strokeColor: "#212529", roughness: rough, opacity: 45,
      }));
    }
  });
  b.text(`${prefix}-min`, lay.x0, lay.height - 28, String(Math.min(...spec.tasks.map((t) => t.start))), 13, { strokeColor: "#495057" });
  b.text(`${prefix}-max`, lay.x1 - 30, lay.height - 28, String(Math.max(...spec.tasks.map((t) => t.end))), 13, { strokeColor: "#495057" });
  return b.finish(spec.title);
}

function renderKanban(spec: Extract<DiagramSpec, { kind: "kanban" }>, opts: RenderOpts): RenderResult {
  const { prefix, ox, oy, rough, spacing } = basis(opts);
  const b = new Builder(prefix, ox, oy, rough, spacing);
  const lay = layoutKanban(spec, { spacing });
  lay.columns.forEach((col, ci) => {
    b.shape("rectangle", `${prefix}-col-${ci}`, col.box.x, col.box.y, col.box.w, col.box.h, "", { backgroundColor: "#f8f9fa", strokeColor: "#adb5bd" });
    b.text(`${prefix}-coltitle-${ci}`, col.box.x + 14, col.box.y + 14, cleanLabel(col.title), 20);
    col.cards.forEach((card, ki) => {
      const src = spec.columns[ci].cards[ki];
      b.shape("rectangle", `${prefix}-card-${ci}-${ki}`, col.box.x + card.x, col.box.y + card.y, card.w, card.h, cleanLabel(src), {
        backgroundColor: PALETTE[ci % PALETTE.length],
      });
    });
  });
  return b.finish(spec.title);
}

function renderTableLike(spec: Extract<DiagramSpec, { kind: "table" | "matrix" }>, opts: RenderOpts): RenderResult {
  const { prefix, ox, oy, rough, spacing } = basis(opts);
  const b = new Builder(prefix, ox, oy, rough, spacing);
  const headers = spec.kind === "table" ? spec.headers : ["", ...spec.cols];
  const rows = spec.kind === "table" ? spec.rows : spec.rows.map((r, i) => [r, ...((spec.cells[i] ?? []).slice(0, spec.cols.length))]);
  const lay = layoutTable(headers, rows, { spacing });
  lay.cells.forEach((rowBoxes, ri) => {
    rowBoxes.forEach((box, ci) => {
      const isHeader = ri === 0;
      const isRowHeader = spec.kind === "matrix" && ci === 0 && ri > 0;
      const text = isHeader ? headers[ci] : rows[ri - 1]?.[ci] ?? "";
      b.shape("rectangle", `${prefix}-cell-${ri}-${ci}`, box.x, box.y, box.w, box.h, cleanLabel(String(text)), {
        backgroundColor: isHeader ? "#212529" : isRowHeader ? "#e9ecef" : "#ffffff",
        strokeColor: "#adb5bd",
        label: { text: cleanLabel(String(text)), fontSize: isHeader ? 16 : 15, strokeColor: isHeader ? "#ffffff" : INK },
      });
    });
  });
  return b.finish(spec.title);
}

function renderVenn(spec: Extract<DiagramSpec, { kind: "venn" }>, opts: RenderOpts): RenderResult {
  const { prefix, ox, oy, rough, spacing } = basis(opts);
  const b = new Builder(prefix, ox, oy, rough, spacing);
  const lay = layoutVenn(spec.sets.length, { spacing });
  lay.ellipses.forEach((e, i) => {
    b.elements.push(
      ellipseSkeleton(`${prefix}-set-${i}`, ox + e.x, oy + e.y, e.w, e.h, "", {
        backgroundColor: PALETTE[i % PALETTE.length],
        strokeColor: INK,
        opacity: 55,
        roughness: rough,
        customData: { allowOverlap: true },
      }),
    );
    b.primaryIds.push(`${prefix}-set-${i}`);
  });
  // Labels near outer lobes.
  const labelPos: [number, number][] =
    spec.sets.length === 2
      ? [
          [lay.ellipses[0].x + lay.ellipses[0].w * 0.22, lay.ellipses[0].y + 30],
          [lay.ellipses[1].x + lay.ellipses[1].w * 0.62, lay.ellipses[1].y + 30],
        ]
      : [
          [lay.ellipses[0].x + lay.ellipses[0].w / 2 - 40, lay.ellipses[0].y + 18],
          [lay.ellipses[1].x + 18, lay.ellipses[1].y + lay.ellipses[1].h - 44],
          [lay.ellipses[2].x + lay.ellipses[2].w - 110, lay.ellipses[2].y + lay.ellipses[2].h - 44],
        ];
  spec.sets.forEach((s, i) => {
    const [x, y] = labelPos[i] ?? [0, 0];
    b.text(`${prefix}-setlabel-${i}`, x, y, cleanLabel(s.label), 18);
  });
  return b.finish(spec.title);
}

function renderCycle(spec: Extract<DiagramSpec, { kind: "cycle" }>, opts: RenderOpts): RenderResult {
  const { prefix, ox, oy, rough, spacing } = basis(opts);
  const b = new Builder(prefix, ox, oy, rough, spacing);
  const lay = layoutCycle(spec.steps, { spacing });
  const rects: Rect[] = spec.steps.map((s, i) => {
    const box = lay.nodes[i];
    return b.shape("ellipse", `${prefix}-step-${i}`, box.x, box.y, box.w, box.h, cleanLabel(s), { backgroundColor: PALETTE[i % PALETTE.length] });
  });
  rects.forEach((r, i) => b.arrow(r, rects[(i + 1) % rects.length]));
  return b.finish(spec.title);
}

/** Render any DiagramSpec to skeletons. Async only for formula/illustration kinds. */
export async function renderSpec(spec: DiagramSpec, opts: RenderOpts = {}): Promise<RenderResult> {
  const { prefix, ox, oy, rough, spacing } = basis(opts);
  switch (spec.kind) {
    case "flowchart":
    case "graph":
    case "concept":
    case "er":
    case "class":
      return renderGraphLike(spec, opts);
    case "mindmap":
    case "tree":
    case "org":
      return renderMindmapLike(spec, opts);
    case "sequence":
      return renderSequence(spec, opts);
    case "timeline":
      return renderTimeline(spec, opts);
    case "gantt":
      return renderGantt(spec, opts);
    case "kanban":
      return renderKanban(spec, opts);
    case "table":
    case "matrix":
      return renderTableLike(spec, opts);
    case "venn":
      return renderVenn(spec, opts);
    case "cycle":
      return renderCycle(spec, opts);
    case "plot": {
      const { elements } = renderPlot(spec, { origin: { x: ox, y: oy }, prefix });
      const bbox = elementsBBox(elements) ?? { x: ox, y: oy, w: 0, h: 0 };
      return { elements, bbox, nodes: elements.filter((e) => e.type === "freedraw").length, edges: 0, droppedEdges: 0 };
    }
    case "chart": {
      const { elements } = renderChart(spec, { origin: { x: ox, y: oy }, prefix });
      const bbox = elementsBBox(elements) ?? { x: ox, y: oy, w: 0, h: 0 };
      return { elements, bbox, nodes: elements.filter((e) => e.type === "rectangle").length, edges: 0, droppedEdges: 0 };
    }
    case "geometry": {
      const { elements } = renderGeometry(spec, { origin: { x: ox, y: oy }, prefix });
      const bbox = elementsBBox(elements) ?? { x: ox, y: oy, w: 0, h: 0 };
      return { elements, bbox, nodes: Object.keys(spec.points).length, edges: (spec.segments ?? []).length, droppedEdges: 0 };
    }
    case "formula": {
      const { elements, files } = await formulaElements([spec.latex], { origin: { x: ox, y: oy }, prefix, render: opts.formulaRender });
      if (spec.title) {
        elements.unshift({ type: "text", id: `${prefix}-title`, x: ox, y: oy - 44, text: spec.title, fontSize: 20 });
      }
      const bbox = elementsBBox(elements) ?? { x: ox, y: oy, w: 0, h: 0 };
      return { elements, files, bbox, nodes: 1, edges: 0, droppedEdges: 0 };
    }
    case "illustration": {
      const clean = sanitizeSvg(spec.svg);
      if (!clean) throw new Error("The SVG was rejected by the sanitizer (unsafe or malformed content).");
      const fileId = `${prefix}-svg-file`;
      const dataURL = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(clean)));
      const wm = /width="([\d.]+)"/.exec(clean)?.[1];
      const hm = /height="([\d.]+)"/.exec(clean)?.[1];
      const vb = /viewBox="([\d.\s-]+)"/.exec(clean)?.[1]?.trim().split(/\s+/).map(Number);
      const width = Math.min(900, Math.max(80, parseFloat(wm ?? "") || vb?.[2] || 480));
      const height = Math.min(900, Math.max(80, parseFloat(hm ?? "") || vb?.[3] || 360));
      const elements = [
        ...(spec.title ? [{ type: "text", id: `${prefix}-title`, x: ox, y: oy - 44, text: spec.title, fontSize: 20 }] : []),
        imageSkeleton(`${prefix}-svg`, ox, oy, width, height, fileId),
      ];
      const bbox = elementsBBox(elements) ?? { x: ox, y: oy, w: width, h: height };
      return {
        elements,
        files: { [fileId]: { mimeType: "image/svg+xml", id: fileId, dataURL, created: Date.now() } },
        bbox,
        nodes: 1,
        edges: 0,
        droppedEdges: 0,
      };
    }
  }
  void rough;
  void spacing;
  const fallback = unionBBox([]);
  return { elements: [], bbox: fallback, nodes: 0, edges: 0, droppedEdges: 0 };
}

export { measureLabel };
