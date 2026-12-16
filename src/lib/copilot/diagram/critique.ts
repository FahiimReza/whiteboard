/**
 * Programmatic drawing critique (AI Co-Pilot v2 Stage 4, item 6):
 * deterministic checks over skeletons — pairwise overlap (capped),
 * label overflow (estimated text width vs box), font < 12, unbound
 * arrows, elements crossing the title-frame boundary. Fixes are
 * deterministic only (wrap labels, bump fonts, expand frame); overlap is
 * fixed by re-layout with larger spacing at the skill level. Structure
 * passing these checks is what earns the VERIFIED badge part; diagram
 * content stays model judgment (UNVERIFIED).
 */
import { elementsBBox, type AnyEl } from "@/lib/canvasElements";
import { measureLabel, wrapLabel, type BBox } from "./layout";

export type CritiqueKind = "overlap" | "label-overflow" | "font-too-small" | "unbound-arrow" | "outside-frame";

export type CritiqueIssue = {
  elementId: string;
  kind: CritiqueKind;
  detail: string;
  otherId?: string;
};

const SHAPE_TYPES = new Set(["rectangle", "ellipse", "diamond", "image"]);

function elBBox(el: AnyEl): BBox | null {
  if (typeof el.x !== "number" || typeof el.y !== "number") return null;
  let w = typeof el.width === "number" ? el.width : 0;
  let h = typeof el.height === "number" ? el.height : 0;
  if (Array.isArray(el.points) && el.points.length && (el.type === "line" || el.type === "arrow")) {
    const xs = el.points.map((p: any) => (Array.isArray(p) ? p[0] : 0));
    const ys = el.points.map((p: any) => (Array.isArray(p) ? p[1] : 0));
    w = Math.max(...xs) - Math.min(...xs);
    h = Math.max(...ys) - Math.min(...ys);
  }
  return { x: el.x, y: el.y, w, h };
}

function overlaps(a: BBox, b: BBox): boolean {
  const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  // Touching edges are fine; require real area overlap.
  return ix > 2 && iy > 2;
}

export function critiqueElements(elements: AnyEl[], opts: { maxPairs?: number } = {}): CritiqueIssue[] {
  const issues: CritiqueIssue[] = [];
  const live = elements.filter((e) => e && !e.isDeleted && typeof e.id === "string");
  const byId = new Map(live.map((e) => [e.id, e] as const));
  const shapes = live.filter((e) => SHAPE_TYPES.has(e.type));

  // Pairwise overlap (cap checks at maxPairs collisions reported).
  const maxPairs = opts.maxPairs ?? 200;
  let pairChecks = 0;
  outer: for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      if (++pairChecks > 20000) break outer;
      const a = elBBox(shapes[i]);
      const b = elBBox(shapes[j]);
      if (!a || !b) continue;
      // Venn ellipses intentionally overlap — flagged allowOverlap. Full
      // containment (cards inside a kanban column) is nesting, not overlap.
      if ((shapes[i] as AnyEl).customData?.allowOverlap || (shapes[j] as AnyEl).customData?.allowOverlap) continue;
      const contained =
        (a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h) ||
        (b.x <= a.x && b.y <= a.y && b.x + b.w >= a.x + a.w && b.y + b.h >= a.y + a.h);
      if (contained) continue;
      if (overlaps(a, b)) {
        issues.push({ elementId: shapes[i].id, kind: "overlap", detail: `overlaps ${shapes[j].id}`, otherId: shapes[j].id });
        if (issues.filter((x) => x.kind === "overlap").length >= maxPairs) break outer;
      }
    }
  }

  for (const el of live) {
    if (el.type === "text") {
      const fs = typeof el.fontSize === "number" ? el.fontSize : 16;
      if (fs < 12) issues.push({ elementId: el.id, kind: "font-too-small", detail: `fontSize ${fs} < 12` });
    }
    if (SHAPE_TYPES.has(el.type)) {
      const label = (el.label as AnyEl | undefined)?.text ?? (el.type === "image" ? "" : undefined);
      const fs = (el.label as AnyEl | undefined)?.fontSize;
      if (typeof fs === "number" && fs < 12) {
        issues.push({ elementId: el.id, kind: "font-too-small", detail: `label fontSize ${fs} < 12` });
      }
      if (typeof label === "string" && label.trim()) {
        const box = elBBox(el);
        const need = measureLabel(label, typeof fs === "number" ? fs : 16);
        if (box && need.width > box.w + 24) {
          issues.push({ elementId: el.id, kind: "label-overflow", detail: `label needs ~${Math.round(need.width)}px, box is ${Math.round(box.w)}px` });
        }
      }
    }
    if (el.type === "arrow") {
      const from = el.startBinding?.elementId;
      const to = el.endBinding?.elementId;
      // Positioned arrows (sequence messages, vectors) legitimately have no
      // bindings; flag only arrows that CLAIM a binding that doesn't resolve,
      // or that bind only one end.
      const badFrom = !!from && !byId.has(from);
      const badTo = !!to && !byId.has(to);
      const halfBound = !!from !== !!to;
      if (badFrom || badTo || halfBound) {
        issues.push({ elementId: el.id, kind: "unbound-arrow", detail: "arrow endpoint does not resolve to a shape" });
      }
    }
  }

  // Elements crossing the frame boundary (shapes only; arrows/texts ignored).
  const frame = live.find((e) => e.type === "frame");
  if (frame) {
    const fb = elBBox(frame);
    if (fb) {
      for (const el of shapes) {
        if (el.id === frame.id) continue;
        const b = elBBox(el);
        if (!b) continue;
        const inside = b.x >= fb.x - 1 && b.y >= fb.y - 1 && b.x + b.w <= fb.x + fb.w + 1 && b.y + b.h <= fb.y + fb.h + 1;
        if (!inside) issues.push({ elementId: el.id, kind: "outside-frame", detail: "shape crosses the title frame boundary" });
      }
    }
  }
  return issues;
}

/**
 * Deterministic fixes for the fixable kinds: wrap overflowing labels,
 * bump small fonts to 14, expand the frame to contain stray shapes.
 * Overlap/unbound-arrow are reported, not silently moved (the skill
 * re-layouts with larger spacing for overlap).
 */
export function applyCritiqueFixes(elements: AnyEl[], issues: CritiqueIssue[]): AnyEl[] {
  if (!issues.length) return elements;
  const byId = new Map(elements.map((e) => [e.id, e] as const));
  const wrapIds = new Set(issues.filter((i) => i.kind === "label-overflow").map((i) => i.elementId));
  const fontIds = new Set(issues.filter((i) => i.kind === "font-too-small").map((i) => i.elementId));
  const hasOutside = issues.some((i) => i.kind === "outside-frame");

  const out = elements.map((el) => {
    let next = el;
    if (wrapIds.has(el.id) && (el.label as AnyEl)?.text) {
      const box = elBBox(el);
      // Wrap for the font size AFTER any simultaneous bump fix.
      const fs = fontIds.has(el.id) ? 14 : ((el.label as AnyEl).fontSize ?? 16);
      const maxChars = Math.max(10, Math.floor(((box?.w ?? 200) - 36) / (fs * 0.56)));
      next = { ...next, label: { ...(el.label as AnyEl), text: wrapLabel(String((el.label as AnyEl).text), maxChars) } };
    }
    if (fontIds.has(el.id)) {
      if (el.type === "text") next = { ...next, fontSize: 14 };
      else if ((next.label as AnyEl)?.fontSize != null) next = { ...next, label: { ...(next.label as AnyEl), fontSize: 14 } };
    }
    return next;
  });

  if (hasOutside) {
    const frame = out.find((e) => e.type === "frame");
    const fb = frame ? elBBox(frame) : null;
    const content = elementsBBox(out.filter((e) => e.type !== "frame"));
    if (frame && fb && content) {
      const pad = 28;
      const x1 = Math.min(fb.x, content.x - pad);
      const y1 = Math.min(fb.y, content.y - pad);
      const x2 = Math.max(fb.x + fb.w, content.x + content.w + pad);
      const y2 = Math.max(fb.y + fb.h, content.y + content.h + pad);
      const idx = out.indexOf(frame);
      out[idx] = { ...frame, x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    }
  }
  void byId;
  return out;
}
