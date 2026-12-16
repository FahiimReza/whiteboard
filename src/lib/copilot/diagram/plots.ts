/**
 * Function plots + charts (AI Co-Pilot v2 Stage 4): expressions are
 * sampled with mathjs (compiled once, evaluated per point — never
 * `eval`), roots/extrema found numerically (sign-scan + bisection),
 * asymptotes split polylines at domain gaps/jumps. All output is canvas
 * skeletons; scales are computed in code, never from model numbers.
 */
import { compile } from "mathjs";
import {
  ellipseSkeleton,
  freedrawSkeleton,
  lineSkeleton,
  rectSkeleton,
  type AnyEl,
} from "@/lib/canvasElements";
import type { ChartSpecSchema, PlotSpecSchema } from "./types";
import type { z } from "zod";

export type PlotSpec = z.infer<typeof PlotSpecSchema>;
export type ChartSpec = z.infer<typeof ChartSpecSchema>;

export const SERIES_COLORS = ["#1971c2", "#e8590c", "#2f9e44", "#7048e8", "#a61e4d", "#0b7285"];

const DANGEROUS = /import|evaluate|parse|typeof|constructor|prototype|require|process|global|window|document|__|\[|\]|{|}|;/i;

export type FnEvaluator = ((x: number) => number | null) | null;

/** Compile a math expression to a safe numeric evaluator, or null if rejected. */
export function compileExpr(expr: string): FnEvaluator {
  const e = expr.trim();
  if (!e || e.length > 200 || DANGEROUS.test(e)) return null;
  try {
    const code = compile(e);
    return (x: number) => {
      try {
        const v = code.evaluate({ x });
        const n = typeof v === "number" ? v : Number(v);
        return Number.isFinite(n) ? n : null;
      } catch {
        return null;
      }
    };
  } catch {
    return null;
  }
}

export type Sample = { x: number; y: number | null };

export function sampleFunction(ev: FnEvaluator, xMin: number, xMax: number, n = 240): Sample[] {
  if (!ev) return [];
  const out: Sample[] = [];
  for (let i = 0; i <= n; i++) {
    const x = xMin + ((xMax - xMin) * i) / n;
    out.push({ x, y: ev(x) });
  }
  return out;
}

/** Split samples into drawable segments at nulls, clip overflow, and asymptote jumps. */
export function splitSegments(samples: Sample[], yMin: number, yMax: number): { x: number; y: number }[][] {
  const yRange = Math.max(1e-9, yMax - yMin);
  const segs: { x: number; y: number }[][] = [];
  let cur: { x: number; y: number }[] = [];
  let prev: Sample | null = null;
  const flush = () => {
    if (cur.length > 1) segs.push(cur);
    cur = [];
  };
  for (const s of samples) {
    if (s.y == null || s.y < yMin - yRange * 0.5 || s.y > yMax + yRange * 0.5) {
      flush();
      prev = null;
      continue;
    }
    if (prev && prev.y != null && Math.abs(s.y - prev.y) > yRange * 0.9) {
      flush();
    }
    cur.push({ x: s.x, y: s.y });
    prev = s;
  }
  flush();
  return segs;
}

/** Roots by sign-scan + bisection on the evaluator. */
export function findRoots(ev: FnEvaluator, xMin: number, xMax: number): number[] {
  if (!ev) return [];
  const roots: number[] = [];
  const N = 400;
  let px = xMin;
  let py = ev(xMin);
  for (let i = 1; i <= N; i++) {
    const x = xMin + ((xMax - xMin) * i) / N;
    const y = ev(x);
    if (y != null && py != null) {
      if (y === 0) roots.push(x);
      else if (py !== 0 && Math.sign(y) !== Math.sign(py)) {
        let lo = px, hi = x, flo = py;
        for (let k = 0; k < 60; k++) {
          const mid = (lo + hi) / 2;
          const fm = ev(mid);
          if (fm == null) break;
          if (Math.sign(fm) === Math.sign(flo)) { lo = mid; flo = fm; } else hi = mid;
        }
        roots.push((lo + hi) / 2);
      }
    }
    px = x;
    py = y;
  }
  return roots.filter((r, i) => i === 0 || Math.abs(r - roots[i - 1]) > 1e-6);
}

/** Extrema via numeric-derivative sign changes + bisection. */
export function findExtrema(ev: FnEvaluator, xMin: number, xMax: number): { x: number; y: number; kind: "min" | "max" }[] {
  if (!ev) return [];
  const h = (xMax - xMin) * 1e-4;
  const deriv = (x: number): number | null => {
    const a = ev(x - h);
    const b = ev(x + h);
    return a == null || b == null ? null : (b - a) / (2 * h);
  };
  const out: { x: number; y: number; kind: "min" | "max" }[] = [];
  const N = 400;
  let px = xMin;
  let pd = deriv(xMin);
  for (let i = 1; i <= N; i++) {
    const x = xMin + ((xMax - xMin) * i) / N;
    const d = deriv(x);
    if (d != null && pd != null && pd !== 0 && Math.sign(d) !== Math.sign(pd)) {
      let lo = px, hi = x, flo = pd;
      for (let k = 0; k < 50; k++) {
        const mid = (lo + hi) / 2;
        const fm = deriv(mid);
        if (fm == null) break;
        if (Math.sign(fm) === Math.sign(flo)) { lo = mid; flo = fm; } else hi = mid;
      }
      const xr = (lo + hi) / 2;
      const yr = ev(xr);
      if (yr != null) out.push({ x: xr, y: yr, kind: pd > 0 ? "max" : "min" });
    }
    px = x;
    pd = d;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Skeleton rendering                                                  */
/* ------------------------------------------------------------------ */

export type PlotOpts = { origin?: { x: number; y: number }; width?: number; height?: number; prefix?: string };

function fmt(v: number): string {
  if (!Number.isFinite(v)) return "∞";
  const r = Math.round(v * 1000) / 1000;
  return String(r);
}

function niceTicks(min: number, max: number, count: number): number[] {
  if (min === max) return [min];
  const span = max - min;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const norm = step0 / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(Math.round(v * 1e10) / 1e10);
  return ticks;
}

export function renderPlot(spec: PlotSpec, opts: PlotOpts = {}): { elements: AnyEl[]; roots: Record<string, number[]>; extrema: Record<string, { x: number; y: number; kind: string }[]> } {
  const id = opts.prefix ?? "plot";
  const ox = opts.origin?.x ?? 0;
  const oy = opts.origin?.y ?? 0;
  const W = opts.width ?? 640;
  const H = opts.height ?? 440;
  const padL = 56, padR = 20, padT = spec.title ? 44 : 16, padB = 44;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  // Y range: spec bounds or sampled extent (clamped percentile-ish via max).
  let yMin = spec.yMin ?? -10;
  let yMax = spec.yMax ?? 10;
  const evaluators = spec.functions.map((f) => compileExpr(f.expr));
  if (spec.yMin == null || spec.yMax == null) {
    const ys: number[] = [];
    for (const ev of evaluators) {
      for (const s of sampleFunction(ev, spec.xMin, spec.xMax, 120)) {
        if (s.y != null && Number.isFinite(s.y)) ys.push(s.y);
      }
    }
    if (ys.length) {
      ys.sort((a, b) => a - b);
      const lo = ys[Math.floor(ys.length * 0.02)];
      const hi = ys[Math.floor(ys.length * 0.98)];
      if (spec.yMin == null) yMin = Math.min(lo, -1);
      if (spec.yMax == null) yMax = Math.max(hi, 1);
      if (yMax - yMin < 1e-6) { yMax += 1; yMin -= 1; }
    }
  }
  const X = (x: number) => ox + padL + ((x - spec.xMin) / Math.max(1e-9, spec.xMax - spec.xMin)) * plotW;
  const Y = (y: number) => oy + padT + (1 - (y - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;

  const elements: AnyEl[] = [];
  const roots: Record<string, number[]> = {};
  const extrema: Record<string, { x: number; y: number; kind: string }[]> = {};
  let n = 0;
  const nid = (s: string) => `${id}-${s}-${n++}`;

  if (spec.title) {
    elements.push({ type: "text", id: nid("title"), x: ox + padL, y: oy + 8, text: spec.title, fontSize: 20 });
  }
  // Grid + ticks.
  for (const tx of niceTicks(spec.xMin, spec.xMax, 8)) {
    elements.push(lineSkeleton(nid("gridx"), X(tx), oy + padT, X(tx), oy + padT + plotH, { strokeColor: "#dee2e6", strokeWidth: 1 }));
    elements.push({ type: "text", id: nid("tx"), x: X(tx) - 14, y: oy + padT + plotH + 8, text: fmt(tx), fontSize: 13, strokeColor: "#495057" });
  }
  for (const ty of niceTicks(yMin, yMax, 6)) {
    elements.push(lineSkeleton(nid("gridy"), ox + padL, Y(ty), ox + padL + plotW, Y(ty), { strokeColor: "#dee2e6", strokeWidth: 1 }));
    elements.push({ type: "text", id: nid("ty"), x: ox + 4, y: Y(ty) - 8, text: fmt(ty), fontSize: 13, strokeColor: "#495057" });
  }
  // Axes (through origin when in range, else plot edge).
  const ax = spec.xMin <= 0 && spec.xMax >= 0 ? X(0) : ox + padL;
  const ay = yMin <= 0 && yMax >= 0 ? Y(0) : oy + padT + plotH;
  elements.push(lineSkeleton(nid("axisx"), ox + padL, ay, ox + padL + plotW, ay, { strokeColor: "#212529", strokeWidth: 2 }));
  elements.push(lineSkeleton(nid("axisy"), ax, oy + padT, ax, oy + padT + plotH, { strokeColor: "#212529", strokeWidth: 2 }));

  spec.functions.forEach((f, fi) => {
    const ev = evaluators[fi];
    const color = f.color ?? SERIES_COLORS[fi % SERIES_COLORS.length];
    const samples = sampleFunction(ev, spec.xMin, spec.xMax, 240);
    for (const seg of splitSegments(samples, yMin, yMax)) {
      const pts: [number, number][] = seg.map((p) => [X(p.x), Y(p.y)]);
      elements.push(freedrawSkeleton(nid("curve"), pts, { strokeColor: color, strokeWidth: 2 }));
    }
    const rts = findRoots(ev, spec.xMin, spec.xMax).filter((r) => { const y = ev?.(r); return y != null && y >= yMin && y <= yMax; });
    roots[f.expr] = rts;
    for (const r of rts) {
      elements.push(ellipseSkeleton(nid("root"), X(r) - 6, Y(0) - 6, 12, 12, "", { backgroundColor: color, strokeColor: color }));
      elements.push({ type: "text", id: nid("rootlabel"), x: X(r) - 10, y: Y(0) + 10, text: fmt(r), fontSize: 13, strokeColor: color });
    }
    const ext = findExtrema(ev, spec.xMin, spec.xMax).filter((e) => e.y >= yMin && e.y <= yMax);
    extrema[f.expr] = ext;
    for (const e of ext) {
      elements.push(ellipseSkeleton(nid("extremum"), X(e.x) - 6, Y(e.y) - 6, 12, 12, "", { backgroundColor: "#ffffff", strokeColor: color }));
      elements.push({
        type: "text", id: nid("extremumlabel"), x: X(e.x) + 10, y: Y(e.y) - 20,
        text: `${e.kind === "max" ? "max" : "min"} ≈ (${fmt(e.x)}, ${fmt(e.y)})`, fontSize: 13, strokeColor: color,
      });
    }
    if (f.label) {
      elements.push({ type: "text", id: nid("flabel"), x: ox + padL + 8, y: oy + padT + 8 + fi * 22, text: `y = ${f.label}`, fontSize: 15, strokeColor: color });
    }
  });
  return { elements, roots, extrema };
}

export function renderChart(spec: ChartSpec, opts: PlotOpts = {}): { elements: AnyEl[] } {
  const id = opts.prefix ?? "chart";
  const ox = opts.origin?.x ?? 0;
  const oy = opts.origin?.y ?? 0;
  const W = opts.width ?? 640;
  const H = opts.height ?? 440;
  let n = 0;
  const nid = (s: string) => `${id}-${s}-${n++}`;
  const elements: AnyEl[] = [];
  if (spec.title) elements.push({ type: "text", id: nid("title"), x: ox, y: oy + 4, text: spec.title, fontSize: 20 });
  const top = oy + (spec.title ? 44 : 8);
  const plotH = H - (top - oy) - 56;
  const plotW = W - 70;
  const gx = ox + 56;

  if (spec.chartType === "scatter") {
    const pts = spec.points ?? [];
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const xMin = Math.min(0, ...xs), xMax = Math.max(1, ...xs);
    const yMin = Math.min(0, ...ys), yMax = Math.max(1, ...ys);
    elements.push(lineSkeleton(nid("ax"), gx, top + plotH, gx + plotW, top + plotH, { strokeColor: "#212529", strokeWidth: 2 }));
    elements.push(lineSkeleton(nid("ay"), gx, top, gx, top + plotH, { strokeColor: "#212529", strokeWidth: 2 }));
    pts.forEach((p) => {
      const px = gx + ((p.x - xMin) / (xMax - xMin)) * plotW;
      const py = top + (1 - (p.y - yMin) / (yMax - yMin)) * plotH;
      elements.push(ellipseSkeleton(nid("pt"), px - 6, py - 6, 12, 12, "", { backgroundColor: SERIES_COLORS[0], strokeColor: SERIES_COLORS[0] }));
      if (p.label) elements.push({ type: "text", id: nid("pl"), x: px + 9, y: py - 8, text: p.label, fontSize: 13 });
    });
    return { elements };
  }

  const labels = spec.labels ?? [];
  const values = spec.values ?? [];
  const count = Math.max(labels.length, values.length, 1);
  const maxV = Math.max(1, ...values);

  if (spec.chartType === "pie") {
    const cx = ox + W / 2;
    const cy = top + plotH / 2;
    const r = Math.min(plotW, plotH) / 2 - 10;
    const total = values.reduce((a, b) => a + b, 0) || 1;
    let ang = -Math.PI / 2;
    values.forEach((v, i) => {
      const sweep = (v / total) * Math.PI * 2;
      const pts: [number, number][] = [[cx, cy]];
      const steps = Math.max(3, Math.ceil(sweep / 0.25));
      for (let k = 0; k <= steps; k++) {
        const a = ang + (sweep * k) / steps;
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
      pts.push([cx, cy]);
      elements.push(freedrawSkeleton(nid("slice"), pts, {
        backgroundColor: SERIES_COLORS[i % SERIES_COLORS.length],
        fillStyle: "solid",
        strokeColor: "#212529",
      }));
      const mid = ang + sweep / 2;
      const lx = cx + r * 0.62 * Math.cos(mid);
      const ly = cy + r * 0.62 * Math.sin(mid);
      elements.push({ type: "text", id: nid("pl"), x: lx - 24, y: ly - 8, text: `${labels[i] ?? ""} ${Math.round((v / total) * 100)}%`, fontSize: 13 });
      ang += sweep;
    });
    return { elements };
  }

  // bar / line / histogram share axes.
  elements.push(lineSkeleton(nid("ax"), gx, top + plotH, gx + plotW, top + plotH, { strokeColor: "#212529", strokeWidth: 2 }));
  elements.push(lineSkeleton(nid("ay"), gx, top, gx, top + plotH, { strokeColor: "#212529", strokeWidth: 2 }));
  for (const ty of niceTicks(0, maxV, 5)) {
    const py = top + (1 - ty / maxV) * plotH;
    elements.push({ type: "text", id: nid("ty"), x: gx - 44, y: py - 7, text: fmt(ty), fontSize: 13, strokeColor: "#495057" });
    elements.push(lineSkeleton(nid("grid"), gx, py, gx + plotW, py, { strokeColor: "#dee2e6", strokeWidth: 1 }));
  }
  const slot = plotW / count;
  if (spec.chartType === "bar" || spec.chartType === "histogram") {
    values.forEach((v, i) => {
      const bw = Math.min(90, slot * 0.62);
      const bh = (v / maxV) * plotH;
      const bx = gx + i * slot + (slot - bw) / 2;
      elements.push(rectSkeleton(nid("bar"), bx, top + plotH - bh, bw, Math.max(2, bh), "", {
        backgroundColor: SERIES_COLORS[i % SERIES_COLORS.length],
        strokeColor: SERIES_COLORS[i % SERIES_COLORS.length],
        fillStyle: "solid",
      }));
      elements.push({ type: "text", id: nid("v"), x: bx + bw / 2 - 12, y: top + plotH - bh - 22, text: fmt(v), fontSize: 13 });
      elements.push({ type: "text", id: nid("l"), x: bx + bw / 2 - 24, y: top + plotH + 8, text: labels[i] ?? "", fontSize: 13 });
    });
  } else {
    // line chart
    const pts: [number, number][] = values.map((v, i) => [gx + i * slot + slot / 2, top + (1 - v / maxV) * plotH]);
    if (pts.length > 1) elements.push(freedrawSkeleton(nid("line"), pts, { strokeColor: SERIES_COLORS[0], strokeWidth: 2 }));
    pts.forEach(([px, py], i) => {
      elements.push(ellipseSkeleton(nid("pt"), px - 5, py - 5, 10, 10, "", { backgroundColor: SERIES_COLORS[0], strokeColor: SERIES_COLORS[0] }));
      elements.push({ type: "text", id: nid("v"), x: px - 12, y: py - 24, text: fmt(values[i]), fontSize: 13 });
      elements.push({ type: "text", id: nid("l"), x: px - 24, y: top + plotH + 8, text: labels[i] ?? "", fontSize: 13 });
    });
  }
  return { elements };
}

/** Horizontal number line with tick marks + labels. */
export function renderNumberLine(min: number, max: number, opts: PlotOpts & { marks?: number[] } = {}): { elements: AnyEl[] } {
  const id = opts.prefix ?? "numline";
  const ox = opts.origin?.x ?? 0;
  const oy = opts.origin?.y ?? 0;
  const W = opts.width ?? 640;
  let n = 0;
  const nid = (s: string) => `${id}-${s}-${n++}`;
  const elements: AnyEl[] = [];
  const X = (v: number) => ox + 30 + ((v - min) / Math.max(1e-9, max - min)) * (W - 60);
  const y = oy + 40;
  elements.push(lineSkeleton(nid("axis"), ox + 20, y, ox + W - 20, y, { strokeColor: "#212529", strokeWidth: 2 }));
  const marks = opts.marks ?? niceTicks(min, max, 10);
  for (const m of marks) {
    elements.push(lineSkeleton(nid("tick"), X(m), y - 8, X(m), y + 8, { strokeColor: "#212529", strokeWidth: 2 }));
    elements.push({ type: "text", id: nid("label"), x: X(m) - 12, y: y + 14, text: fmt(m), fontSize: 14 });
  }
  return { elements };
}

/** Vectors from the origin (or a common tail) with labelled arrows. */
export function renderVectors(
  vectors: { dx: number; dy: number; label?: string; color?: string }[],
  opts: PlotOpts = {},
): { elements: AnyEl[] } {
  const id = opts.prefix ?? "vec";
  const ox = (opts.origin?.x ?? 0) + 80;
  const oy = (opts.origin?.y ?? 0) + 200;
  let n = 0;
  const nid = (s: string) => `${id}-${s}-${n++}`;
  const elements: AnyEl[] = [];
  const scale = opts.width ? opts.width / 400 : 1;
  elements.push(ellipseSkeleton(nid("origin"), ox - 5, oy - 5, 10, 10, "", { backgroundColor: "#212529", strokeColor: "#212529" }));
  vectors.forEach((v, i) => {
    const color = v.color ?? SERIES_COLORS[i % SERIES_COLORS.length];
    const ex = ox + v.dx * scale * 40;
    const ey = oy - v.dy * scale * 40;
    elements.push({
      type: "arrow", id: nid("vec"), x: ox, y: oy,
      points: [[0, 0], [ex - ox, ey - oy]],
      endArrowhead: "arrow", strokeColor: color, strokeWidth: 2,
    });
    elements.push({ type: "text", id: nid("label"), x: ex + 8, y: ey - 8, text: v.label ?? `v${i + 1}`, fontSize: 15, strokeColor: color });
  });
  return { elements };
}
