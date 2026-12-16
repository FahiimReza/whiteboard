/**
 * Geometry + physics-basics rendering (AI Co-Pilot v2 Stage 4): true
 * proportions from spec coordinates (scaled uniformly to fit), labelled
 * points/segments/circles/angle arcs, free-body diagrams, inclined
 * planes, and simple circuit symbols as line/shape compositions.
 */
import {
  ellipseSkeleton,
  freedrawSkeleton,
  lineSkeleton,
  rectSkeleton,
  type AnyEl,
} from "@/lib/canvasElements";
import type { z } from "zod";
import type { GeometrySpecSchema } from "./types";

export type GeometrySpec = z.infer<typeof GeometrySpecSchema>;

export type GeometryOpts = { origin?: { x: number; y: number }; scale?: number; prefix?: string; width?: number; height?: number };

export function renderGeometry(spec: GeometrySpec, opts: GeometryOpts = {}): { elements: AnyEl[] } {
  const id = opts.prefix ?? "geo";
  const ox = opts.origin?.x ?? 0;
  const oy = opts.origin?.y ?? 0;
  const entries = Object.entries(spec.points);
  let n = 0;
  const nid = (s: string) => `${id}-${s}-${n++}`;
  const elements: AnyEl[] = [];
  if (!entries.length) return { elements };

  const xs = entries.map(([, p]) => p[0]);
  const ys = entries.map(([, p]) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const spanX = Math.max(1e-9, maxX - minX);
  const spanY = Math.max(1e-9, maxY - minY);
  const fitW = opts.width ?? 560;
  const fitH = opts.height ?? 420;
  const fitted = Math.min(fitW / spanX, fitH / spanY);
  const scale = opts.scale ?? (entries.length > 1 && (spanX > 0 || spanY > 0) ? fitted : 40);
  const s = Number.isFinite(scale) && scale > 0 ? scale : 40;
  const margin = 60;
  const X = (x: number) => ox + margin + (x - minX) * s;
  const Y = (y: number) => oy + margin + (maxY - y) * s; // math y-up → canvas y-down

  if (spec.title) elements.push({ type: "text", id: nid("title"), x: ox, y: oy, text: spec.title, fontSize: 20 });

  for (const [name, [x, y]] of entries) {
    elements.push(ellipseSkeleton(nid("dot"), X(x) - 5, Y(y) - 5, 10, 10, "", { backgroundColor: "#212529", strokeColor: "#212529" }));
    elements.push({ type: "text", id: nid("label"), x: X(x) + 10, y: Y(y) - 18, text: name, fontSize: 16 });
  }
  for (const [a, b] of spec.segments ?? []) {
    const pa = spec.points[a];
    const pb = spec.points[b];
    if (!pa || !pb) continue;
    elements.push(lineSkeleton(nid("seg"), X(pa[0]), Y(pa[1]), X(pb[0]), Y(pb[1]), { strokeColor: "#868e96", strokeWidth: 2 }));
  }
  for (const c of spec.circles ?? []) {
    const center = spec.points[c.center];
    if (!center) continue;
    const d = 2 * c.r * s;
    elements.push(ellipseSkeleton(nid("circle"), X(center[0]) - d / 2, Y(center[1]) - d / 2, d, d, "", { strokeColor: "#1971c2", strokeWidth: 2 }));
    if (c.label) {
      elements.push({ type: "text", id: nid("clabel"), x: X(center[0]) + d / 2 + 8, y: Y(center[1]) - 10, text: c.label, fontSize: 15, strokeColor: "#1971c2" });
    }
    // radius tick
    elements.push(lineSkeleton(nid("radius"), X(center[0]), Y(center[1]), X(center[0]) + c.r * s, Y(center[1]), { strokeColor: "#1971c2", strokeWidth: 1 }));
  }
  for (const a of spec.angles ?? []) {
    const v = spec.points[a.vertex];
    const pa = spec.points[a.a];
    const pb = spec.points[a.b];
    if (!v || !pa || !pb) continue;
    const a1 = Math.atan2(-(pa[1] - v[1]), pa[0] - v[0]); // canvas-angle (y flipped)
    const a2 = Math.atan2(-(pb[1] - v[1]), pb[0] - v[0]);
    const r = 44;
    const pts: [number, number][] = [];
    const steps = 16;
    let delta = a2 - a1;
    while (delta > Math.PI) delta -= 2 * Math.PI;
    while (delta < -Math.PI) delta += 2 * Math.PI;
    for (let k = 0; k <= steps; k++) {
      const ang = a1 + (delta * k) / steps;
      pts.push([X(v[0]) + r * Math.cos(ang), Y(v[1]) + r * Math.sin(ang)]);
    }
    elements.push(freedrawSkeleton(nid("arc"), pts, { strokeColor: "#e8590c", strokeWidth: 2 }));
    const mid = a1 + delta / 2;
    elements.push({
      type: "text", id: nid("alabel"),
      x: X(v[0]) + (r + 8) * Math.cos(mid) - 8, y: Y(v[1]) + (r + 8) * Math.sin(mid) - 8,
      text: a.label ?? "θ", fontSize: 16, strokeColor: "#e8590c",
    });
  }
  return { elements };
}

/** Free-body diagram: labelled body box with force arrows at angles. */
export function renderFreeBody(
  forces: { angleDeg: number; magnitude: number; label: string; color?: string }[],
  opts: GeometryOpts & { bodyLabel?: string } = {},
): { elements: AnyEl[] } {
  const id = opts.prefix ?? "fbd";
  const ox = (opts.origin?.x ?? 0) + 220;
  const oy = (opts.origin?.y ?? 0) + 180;
  let n = 0;
  const nid = (s: string) => `${id}-${s}-${n++}`;
  const elements: AnyEl[] = [];
  elements.push(rectSkeleton(nid("body"), ox - 45, oy - 32, 90, 64, opts.bodyLabel ?? "m", {
    backgroundColor: "#dbe4ff",
    strokeColor: "#212529",
    label: { text: opts.bodyLabel ?? "m", fontSize: 18 },
  }));
  for (const f of forces) {
    const a = (f.angleDeg * Math.PI) / 180;
    const len = 60 + f.magnitude * 30;
    const ex = ox + len * Math.cos(a);
    const ey = oy - len * Math.sin(a);
    const sx = ox + 45 * Math.cos(a);
    const sy = oy - 45 * Math.sin(a) * 0.7;
    elements.push({
      type: "arrow", id: nid("force"), x: sx, y: sy,
      points: [[0, 0], [ex - sx, ey - sy]],
      endArrowhead: "arrow", strokeColor: f.color ?? "#e8590c", strokeWidth: 2,
    });
    elements.push({ type: "text", id: nid("flabel"), x: ex + 8, y: ey - 8, text: f.label, fontSize: 15, strokeColor: f.color ?? "#e8590c" });
  }
  return { elements };
}

/** Inclined plane: wedge lines, rotated block, angle arc + label. */
export function renderInclinedPlane(angleDeg: number, opts: GeometryOpts & { label?: string } = {}): { elements: AnyEl[] } {
  const id = opts.prefix ?? "incline";
  const ox = opts.origin?.x ?? 0;
  const oy = opts.origin?.y ?? 0;
  let n = 0;
  const nid = (s: string) => `${id}-${s}-${n++}`;
  const elements: AnyEl[] = [];
  const a = (angleDeg * Math.PI) / 180;
  const L = 340;
  const topX = ox + L * Math.cos(a);
  const topY = oy + 40 + L * Math.sin(a);
  const baseY = oy + 40 + L * Math.sin(a);
  // wedge: base, slope, vertical
  elements.push(lineSkeleton(nid("base"), ox, baseY, ox + L, baseY, { strokeColor: "#212529", strokeWidth: 2 }));
  elements.push(lineSkeleton(nid("slope"), ox, baseY, topX, topY, { strokeColor: "#212529", strokeWidth: 2 }));
  elements.push(lineSkeleton(nid("vert"), topX, topY, ox + L, baseY, { strokeColor: "#868e96", strokeWidth: 1 }));
  // block sitting on slope, rotated with the plane
  const bx = ox + L * 0.45 * Math.cos(a);
  const by = baseY - L * 0.45 * Math.sin(a);
  elements.push(rectSkeleton(nid("block"), bx - 36, by - 56, 72, 44, opts.label ?? "m", {
    angle: -a,
    backgroundColor: "#fff3bf",
    strokeColor: "#212529",
  }));
  // angle arc at bottom-left
  const pts: [number, number][] = [];
  for (let k = 0; k <= 12; k++) {
    const ang = (-a * k) / 12;
    pts.push([ox + 56 * Math.cos(ang), baseY + 56 * Math.sin(ang)]);
  }
  elements.push(freedrawSkeleton(nid("arc"), pts, { strokeColor: "#e8590c", strokeWidth: 2 }));
  elements.push({ type: "text", id: nid("alabel"), x: ox + 68, y: baseY - 14, text: `${angleDeg}°`, fontSize: 16, strokeColor: "#e8590c" });
  return { elements };
}

/**
 * Simple circuit: rectangular wire loop with a battery (offset line pair),
 * resistor (zigzag), and bulb (circle with X) symbols. Components listed
 * are placed around the loop in order.
 */
export function renderCircuit(
  components: ("battery" | "resistor" | "bulb" | "switch")[],
  opts: GeometryOpts & { label?: string } = {},
): { elements: AnyEl[] } {
  const id = opts.prefix ?? "ckt";
  const ox = opts.origin?.x ?? 0;
  const oy = opts.origin?.y ?? 0;
  let n = 0;
  const nid = (s: string) => `${id}-${s}-${n++}`;
  const elements: AnyEl[] = [];
  const W = 420, H = 240;
  const x0 = ox + 60, y0 = oy + 60;
  // Slots along the loop: top, right, bottom, left centers.
  const slots = [
    { x: x0 + W / 2, y: y0, horiz: true },
    { x: x0 + W, y: y0 + H / 2, horiz: false },
    { x: x0 + W / 2, y: y0 + H, horiz: true },
    { x: x0, y: y0 + H / 2, horiz: false },
  ];
  // Full loop wires first (components overdraw their slot).
  elements.push(lineSkeleton(nid("w1"), x0, y0, x0 + W, y0, { strokeColor: "#212529", strokeWidth: 2 }));
  elements.push(lineSkeleton(nid("w2"), x0 + W, y0, x0 + W, y0 + H, { strokeColor: "#212529", strokeWidth: 2 }));
  elements.push(lineSkeleton(nid("w3"), x0 + W, y0 + H, x0, y0 + H, { strokeColor: "#212529", strokeWidth: 2 }));
  elements.push(lineSkeleton(nid("w4"), x0, y0 + H, x0, y0, { strokeColor: "#212529", strokeWidth: 2 }));

  const drawBattery = (cx: number, cy: number, horiz: boolean) => {
    const g = 26;
    if (horiz) {
      elements.push(lineSkeleton(nid("bat1"), cx - 8, cy - 26, cx - 8, cy + 26, { strokeColor: "#212529", strokeWidth: 2 }));
      elements.push(lineSkeleton(nid("bat2"), cx + 8, cy - 14, cx + 8, cy + 14, { strokeColor: "#212529", strokeWidth: 4 }));
      elements.push(lineSkeleton(nid("batw"), cx - g, cy, cx - 8, cy, { strokeColor: "#ffffff", strokeWidth: 6 }));
      elements.push(lineSkeleton(nid("batw2"), cx + 8, cy, cx + g, cy, { strokeColor: "#ffffff", strokeWidth: 6 }));
    } else {
      elements.push(lineSkeleton(nid("bat1"), cx - 26, cy - 8, cx + 26, cy - 8, { strokeColor: "#212529", strokeWidth: 2 }));
      elements.push(lineSkeleton(nid("bat2"), cx - 14, cy + 8, cx + 14, cy + 8, { strokeColor: "#212529", strokeWidth: 4 }));
      elements.push(lineSkeleton(nid("batw"), cx, cy - 26, cx, cy - 8, { strokeColor: "#ffffff", strokeWidth: 6 }));
      elements.push(lineSkeleton(nid("batw2"), cx, cy + 8, cx, cy + 26, { strokeColor: "#ffffff", strokeWidth: 6 }));
    }
  };
  const drawResistor = (cx: number, cy: number, horiz: boolean) => {
    const pts: [number, number][] = [];
    const len = 84;
    const amp = 16;
    const teeth = 6;
    for (let k = 0; k <= teeth * 2; k++) {
      const t = -len / 2 + (len * k) / (teeth * 2);
      const off = k % 2 === 0 ? 0 : amp * (k % 4 === 1 ? 1 : -1);
      pts.push(horiz ? [cx + t, cy + off] : [cx + off, cy + t]);
    }
    elements.push(freedrawSkeleton(nid("res"), pts, { strokeColor: "#212529", strokeWidth: 2 }));
  };
  const drawBulb = (cx: number, cy: number) => {
    elements.push(ellipseSkeleton(nid("bulb"), cx - 24, cy - 24, 48, 48, "", { strokeColor: "#212529", strokeWidth: 2, backgroundColor: "#fff9db" }));
    elements.push(lineSkeleton(nid("bx1"), cx - 14, cy - 14, cx + 14, cy + 14, { strokeColor: "#212529", strokeWidth: 1 }));
    elements.push(lineSkeleton(nid("bx2"), cx + 14, cy - 14, cx - 14, cy + 14, { strokeColor: "#212529", strokeWidth: 1 }));
  };
  const drawSwitch = (cx: number, cy: number, horiz: boolean) => {
    elements.push(lineSkeleton(nid("sw1"), cx - 20, cy, cx - 6, cy, { strokeColor: "#212529", strokeWidth: 2 }));
    elements.push(lineSkeleton(nid("sw2"), cx + 22, cy, cx + 36, cy, { strokeColor: "#212529", strokeWidth: 2 }));
    const tip: [number, number] = horiz ? [cx + 26, cy - 26] : [cx + 26, cy - 18];
    const base: [number, number] = horiz ? [cx - 6, cy] : [cx, cy - 6];
    elements.push(lineSkeleton(nid("swblade"), base[0], base[1], tip[0], tip[1], { strokeColor: "#212529", strokeWidth: 2 }));
  };

  components.slice(0, 4).forEach((c, i) => {
    const slot = slots[i % slots.length];
    if (c === "battery") drawBattery(slot.x, slot.y, slot.horiz);
    else if (c === "resistor") drawResistor(slot.x, slot.y, slot.horiz);
    else if (c === "bulb") drawBulb(slot.x, slot.y);
    else drawSwitch(slot.x, slot.y, slot.horiz);
  });
  return { elements };
}
