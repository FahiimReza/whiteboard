/**
 * Deterministic diagram layout (AI Co-Pilot v2 Stage 4): dagre for
 * flow/graph/org/concept edge graphs, d3-hierarchy for mindmap/tree,
 * hand-rolled grid math for the rest. The model never supplies
 * coordinates — every position here is computed from label sizes.
 */
import dagre from "@dagrejs/dagre";
import { hierarchy, tree as d3tree } from "d3-hierarchy";
import type { DiagramSpec, TreeNodeData } from "./types";

export type BBox = { x: number; y: number; w: number; h: number };
export type Box = BBox & { id: string };

export type LayoutOpts = { spacing?: number; rankdir?: "TB" | "LR" };

const FONT = 16;

/** Estimated box for a (possibly multi-line) label. Pure; used by layout + critique. */
export function measureLabel(label: string, fontSize = FONT): { width: number; height: number } {
  const padX = 36;
  const lines = String(label)
    .split("\n")
    .flatMap((part) => wrapLine(part, Math.max(12, Math.floor(320 / (fontSize * 0.56)))));
  const longest = Math.max(...lines.map((l) => l.length), 1);
  const width = Math.min(360, Math.max(150, Math.ceil(longest * fontSize * 0.56) + padX));
  const height = Math.max(52, lines.length * (fontSize + 8) + 28);
  return { width, height };
}

export function wrapLine(line: string, maxChars: number): string[] {
  const words = line.split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= maxChars) cur += " " + w;
    else { out.push(cur); cur = w; }
    while (cur.length > maxChars) {
      out.push(cur.slice(0, maxChars));
      cur = cur.slice(maxChars);
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Wrap label text so each line fits `maxChars` (critique fix + renderer). */
export function wrapLabel(label: string, maxChars: number): string {
  return String(label).split("\n").flatMap((l) => wrapLine(l, maxChars)).join("\n");
}

/* ------------------------------------------------------------------ */
/* dagre graphs                                                        */
/* ------------------------------------------------------------------ */

export function layoutDagre(
  nodes: { id: string; label: string }[],
  edges: { from: string; to: string }[],
  opts: LayoutOpts = {},
): Map<string, Box> {
  const spacing = opts.spacing ?? 1;
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: opts.rankdir ?? "TB", nodesep: 40 * spacing, edgesep: 24 * spacing, ranksep: 64 * spacing });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) {
    const { width, height } = measureLabel(n.label);
    g.setNode(n.id, { width, height });
  }
  const ids = new Set(nodes.map((n) => n.id));
  const seenEdge = new Set<string>();
  for (const e of edges) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    const key = `${e.from}->${e.to}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    g.setEdge(e.from, e.to);
  }
  dagre.layout(g);
  const boxes = new Map<string, Box>();
  let minX = Infinity, minY = Infinity;
  const raw: Box[] = [];
  for (const n of nodes) {
    const dn = g.node(n.id);
    if (!dn) continue;
    const b: Box = { id: n.id, x: dn.x - dn.width / 2, y: dn.y - dn.height / 2, w: dn.width, h: dn.height };
    raw.push(b);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
  }
  for (const b of raw) boxes.set(b.id, { ...b, x: b.x - minX, y: b.y - minY });
  return boxes;
}

/* ------------------------------------------------------------------ */
/* d3-hierarchy trees (mindmap / tree / org)                           */
/* ------------------------------------------------------------------ */

export type TreeEntry = { id: string; label: string; depth: number; parentId: string | null; box: Box };

export function layoutTree(root: TreeNodeData, opts: LayoutOpts = {}): TreeEntry[] {
  const spacing = opts.spacing ?? 1;
  const data = hierarchy(root, (d) => d.children ?? []);
  const layout = d3tree<TreeNodeData>().nodeSize([250 * spacing, 120 * spacing]);
  const laid = layout(data);
  const entries: TreeEntry[] = [];
  let minX = Infinity, minY = Infinity;
  const assign = (n: import("d3-hierarchy").HierarchyPointNode<TreeNodeData>, id: string, parentId: string | null) => {
    const { width, height } = measureLabel(n.data.label);
    const box: Box = { id, x: n.x - width / 2, y: n.y - height / 2, w: width, h: height };
    entries.push({ id, label: n.data.label, depth: n.depth, parentId, box });
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    (n.children ?? []).forEach((c, i) => assign(c, `${id}.${i}`, id));
  };
  assign(laid, "root", null);
  for (const e of entries) {
    e.box.x -= minX;
    e.box.y -= minY;
  }
  return entries;
}

/* ------------------------------------------------------------------ */
/* Free-space placement                                                */
/* ------------------------------------------------------------------ */

function collides(a: BBox, b: BBox, gap: number): boolean {
  return a.x - gap < b.x + b.w && a.x + a.w + gap > b.x && a.y - gap < b.y + b.h && a.y + a.h + gap > b.y;
}

/**
 * Find a free spot for a w×h box near `anchor`: try the anchor, then right
 * of / below each existing box (nearest first), else below everything.
 */
export function findFreeSpace(existing: BBox[], anchor: { x: number; y: number }, w: number, h: number, gap = 60): { x: number; y: number } {
  const fits = (x: number, y: number) => !existing.some((b) => collides({ x, y, w, h }, b, gap));
  if (fits(anchor.x, anchor.y)) return { x: anchor.x, y: anchor.y };
  const candidates: { x: number; y: number; d: number }[] = [];
  for (const b of existing) {
    candidates.push({ x: b.x + b.w + gap, y: b.y, d: Math.abs(b.x + b.w + gap - anchor.x) + Math.abs(b.y - anchor.y) });
    candidates.push({ x: b.x, y: b.y + b.h + gap, d: Math.abs(b.x - anchor.x) + Math.abs(b.y + b.h + gap - anchor.y) });
    candidates.push({ x: b.x + b.w + gap, y: b.y + b.h + gap, d: 1e9 });
  }
  candidates.sort((a, b) => a.d - b.d);
  for (const c of candidates) {
    if (fits(c.x, c.y)) return { x: c.x, y: c.y };
  }
  const maxBottom = existing.reduce((m, b) => Math.max(m, b.y + b.h), anchor.y);
  return { x: anchor.x, y: maxBottom + gap };
}

export function unionBBox(boxes: BBox[]): BBox {
  if (!boxes.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x1 = Math.min(...boxes.map((b) => b.x));
  const y1 = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.w));
  const y2 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/* ------------------------------------------------------------------ */
/* Custom grids: sequence / timeline / gantt / kanban / table / cycle  */
/* ------------------------------------------------------------------ */

export type SequenceLayout = {
  actors: Box[];
  messages: { fromIdx: number; toIdx: number; label: string; y: number }[];
  width: number;
  height: number;
  actorW: number;
};

export function layoutSequence(spec: Extract<DiagramSpec, { kind: "sequence" }>, opts: LayoutOpts = {}): SequenceLayout {
  const spacing = opts.spacing ?? 1;
  const actorW = 200;
  const gapX = 90 * spacing;
  const topH = 64;
  const msgGap = 78 * spacing;
  const actors: Box[] = spec.actors.map((_, i) => ({ id: `actor-${i}`, x: i * (actorW + gapX), y: 0, w: actorW, h: topH }));
  const messages = spec.messages.map((m, i) => ({ fromIdx: m.from, toIdx: m.to, label: m.label, y: topH + 46 + i * msgGap }));
  const height = topH + 70 + spec.messages.length * msgGap;
  return { actors, messages, width: spec.actors.length * actorW + (spec.actors.length - 1) * gapX, height, actorW };
}

export type TimelineLayout = { events: Box[]; y: number; width: number; height: number };

export function layoutTimeline(spec: Extract<DiagramSpec, { kind: "timeline" }>, opts: LayoutOpts = {}): TimelineLayout {
  const spacing = opts.spacing ?? 1;
  const gapX = 56 * spacing;
  const y = 120;
  let cursor = 0;
  const events: Box[] = spec.events.map((ev, i) => {
    const full = ev.date ? `${ev.date}\n${ev.label}` : ev.label;
    const { width, height } = measureLabel(full);
    const w = Math.max(170, width);
    const above = i % 2 === 0;
    const box: Box = {
      id: `ev-${i}`,
      x: cursor,
      y: above ? y - height - 40 : y + 40,
      w,
      h: height,
    };
    cursor += w + gapX;
    return box;
  });
  return { events, y, width: cursor - gapX, height: 120 + Math.max(...events.map((e) => e.h), 60) + 80 };
}

export type GanttLayout = {
  rows: { label: string; x: number; w: number; y: number; h: number; progress?: number }[];
  labelW: number;
  x0: number;
  x1: number;
  width: number;
  height: number;
  pxPerUnit: number;
};

export function layoutGantt(spec: Extract<DiagramSpec, { kind: "gantt" }>, opts: LayoutOpts = {}): GanttLayout {
  const spacing = opts.spacing ?? 1;
  const labelW = Math.min(320, Math.max(150, Math.ceil(Math.max(...spec.tasks.map((t) => t.label.length), 1) * FONT * 0.56) + 24));
  const maxEnd = Math.max(...spec.tasks.map((t) => t.end), 1);
  const availW = Math.max(420, spec.tasks.length * 40) * spacing;
  const pxPerUnit = availW / maxEnd;
  const rowH = 44 * spacing;
  const rows = spec.tasks.map((t, i) => ({
    label: t.label,
    x: labelW + t.start * pxPerUnit,
    w: Math.max(24, (t.end - t.start) * pxPerUnit),
    y: 56 + i * (rowH + 14),
    h: rowH,
    progress: t.progress,
  }));
  return { rows, labelW, x0: labelW, x1: labelW + maxEnd * pxPerUnit, width: labelW + maxEnd * pxPerUnit + 20, height: 56 + spec.tasks.length * (rowH + 14) + 10, pxPerUnit };
}

export type TableLayout = { cells: Box[][]; colWidths: number[]; rowHeights: number[]; width: number; height: number };

export function layoutTable(headers: string[], rows: string[][], opts: LayoutOpts = {}): TableLayout {
  const spacing = opts.spacing ?? 1;
  const cols = headers.length;
  const colWidths = headers.map((h, c) => {
    const texts = [h, ...rows.map((r) => r[c] ?? "")];
    const longest = Math.max(...texts.map((t) => Math.max(...String(t).split("\n").map((l) => l.length), 1)));
    return Math.min(340, Math.max(130, Math.ceil(longest * 15 * 0.56) + 28)) * spacing;
  });
  const allRows = [headers, ...rows];
  const rowHeights = allRows.map((r) => {
    const lines = Math.max(...r.map((t) => measureLabel(String(t ?? ""), 15).height));
    return Math.max(44, lines) * (r === headers ? 1 : spacing);
  });
  const cells: Box[][] = [];
  let y = 0;
  allRows.forEach((_row, ri) => {
    const rowBoxes: Box[] = [];
    let x = 0;
    for (let c = 0; c < cols; c++) {
      rowBoxes.push({ id: `cell-${ri}-${c}`, x, y, w: colWidths[c], h: rowHeights[ri] });
      x += colWidths[c];
    }
    cells.push(rowBoxes);
    y += rowHeights[ri];
  });
  return { cells, colWidths, rowHeights, width: colWidths.reduce((a, b) => a + b, 0), height: y };
}

export type KanbanLayout = {
  columns: { title: string; box: Box; cards: Box[] }[];
  width: number;
  height: number;
};

export function layoutKanban(spec: Extract<DiagramSpec, { kind: "kanban" }>, opts: LayoutOpts = {}): KanbanLayout {
  const spacing = opts.spacing ?? 1;
  const colW = 250 * spacing;
  const gapX = 36 * spacing;
  const cardGap = 16 * spacing;
  const columns = spec.columns.map((col, ci) => {
    const cardBoxes: Box[] = [];
    let y = 86;
    for (const card of col.cards) {
      const { height } = measureLabel(card, 15);
      const h = Math.max(64, height);
      cardBoxes.push({ id: `card-${ci}-${cardBoxes.length}`, x: 14, y, w: colW - 28, h });
      y += h + cardGap;
    }
    const h = Math.max(120, y - 86 + 100);
    return { title: col.title, box: { id: `col-${ci}`, x: ci * (colW + gapX), y: 0, w: colW, h }, cards: cardBoxes };
  });
  return {
    columns,
    width: spec.columns.length * colW + (spec.columns.length - 1) * gapX,
    height: Math.max(...columns.map((c) => c.box.h), 120),
  };
}

export type CycleLayout = { nodes: Box[]; cx: number; cy: number; radius: number; width: number; height: number };

export function layoutCycle(steps: string[], opts: LayoutOpts = {}): CycleLayout {
  const spacing = opts.spacing ?? 1;
  const sizes = steps.map((s) => measureLabel(s, 15));
  const maxW = Math.max(...sizes.map((s) => s.width), 150);
  const radius = Math.max(190, (steps.length * (maxW + 60 * spacing)) / (2 * Math.PI));
  const cx = radius + maxW / 2 + 24;
  const cy = radius + 90;
  const nodes: Box[] = steps.map((_s, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / steps.length;
    const { width, height } = sizes[i];
    return { id: `step-${i}`, x: cx + radius * Math.cos(a) - width / 2, y: cy + radius * Math.sin(a) - height / 2, w: width, h: height };
  });
  return { nodes, cx, cy, radius, width: 2 * cx, height: 2 * cy };
}

export type VennLayout = { ellipses: Box[]; width: number; height: number };

export function layoutVenn(count: number, opts: LayoutOpts = {}): VennLayout {
  const spacing = opts.spacing ?? 1;
  const d = 340 * spacing;
  if (count <= 2) {
    return {
      ellipses: [
        { id: "set-0", x: 0, y: 0, w: d, h: d * 0.78 },
        { id: "set-1", x: d * 0.52, y: 0, w: d, h: d * 0.78 },
      ],
      width: d * 1.52,
      height: d * 0.78,
    };
  }
  const centers: [number, number][] = [
    [d * 0.5, d * 0.28],
    [d * 0.28, d * 0.72],
    [d * 0.72, d * 0.72],
  ];
  return {
    ellipses: centers.map(([cx, cy], i) => ({ id: `set-${i}`, x: cx - d / 2, y: cy - d / 2, w: d, h: d })),
    width: d * 1.25,
    height: d * 1.25,
  };
}
