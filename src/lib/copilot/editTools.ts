/**
 * Canvas edit operations (AI Co-Pilot v2 Stage 4, item 7): pure
 * transforms over EXISTING elements by id (scene-graph sourced). Every
 * result is a full replacement element list for ProposedChange — the
 * classifier sees modified existing ids and forces Ask-first; delete
 * sets isDeleted and is therefore never auto-appliable. Arrows bound to
 * moved shapes keep their bindings (positions of arrow endpoints are
 * recomputed by Excalidraw from bindings on convert/update).
 */
import { boundArrowSkeleton, nextUid, type AnyEl } from "@/lib/canvasElements";

export type EditOp =
  | { op: "move"; ids: string[]; dx: number; dy: number }
  | { op: "align"; ids: string[]; mode: "left" | "right" | "top" | "bottom" | "center-x" | "center-y" }
  | { op: "distribute"; ids: string[]; axis: "x" | "y" }
  | { op: "restyle"; ids: string[]; strokeColor?: string; backgroundColor?: string; strokeWidth?: number; roughness?: number }
  | { op: "relabel"; id: string; text: string }
  | { op: "resize"; ids: string[]; width?: number; height?: number; scale?: number }
  | { op: "group"; ids: string[] }
  | { op: "connect"; from: string; to: string; label?: string }
  | { op: "delete"; ids: string[] };

export type EditResult = {
  elements: AnyEl[];
  added: AnyEl[];
  changedIds: string[];
  summary: string;
};

function clone(el: AnyEl): AnyEl {
  return JSON.parse(JSON.stringify(el)) as AnyEl;
}

function center(el: AnyEl): { cx: number; cy: number } {
  return { cx: (el.x ?? 0) + (el.width ?? 0) / 2, cy: (el.y ?? 0) + (el.height ?? 0) / 2 };
}

/** Apply one edit op. Throws Error with a plain message on invalid input. */
export function applyEditOp(elements: AnyEl[], op: EditOp): EditResult {
  const live = elements.filter((e) => e && !e.isDeleted);
  const byId = new Map(live.map((e) => [e.id, e] as const));
  const out = elements.map((e) => clone(e));
  const outById = new Map(out.map((e) => [e.id, e] as const));
  const added: AnyEl[] = [];
  const changed = new Set<string>();

  const need = (ids: string[]): AnyEl[] => {
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length) throw new Error(`No such element(s) on the canvas: ${missing.join(", ")}. Use find_elements or describe_canvas to get current ids.`);
    return ids.map((id) => outById.get(id)!);
  };

  switch (op.op) {
    case "move": {
      if (!Number.isFinite(op.dx) || !Number.isFinite(op.dy)) throw new Error("move needs numeric dx and dy.");
      for (const el of need(op.ids)) {
        el.x = (el.x ?? 0) + op.dx;
        el.y = (el.y ?? 0) + op.dy;
        changed.add(el.id);
      }
      break;
    }
    case "align": {
      const els = need(op.ids);
      if (els.length < 2) throw new Error("align needs at least 2 elements.");
      const target =
        op.mode === "left" ? Math.min(...els.map((e) => e.x ?? 0)) :
        op.mode === "right" ? Math.max(...els.map((e) => (e.x ?? 0) + (e.width ?? 0))) :
        op.mode === "top" ? Math.min(...els.map((e) => e.y ?? 0)) :
        op.mode === "bottom" ? Math.max(...els.map((e) => (e.y ?? 0) + (e.height ?? 0))) :
        op.mode === "center-x" ? els.reduce((s, e) => s + center(e).cx, 0) / els.length :
        els.reduce((s, e) => s + center(e).cy, 0) / els.length;
      for (const el of els) {
        if (op.mode === "left") el.x = target;
        else if (op.mode === "right") el.x = target - (el.width ?? 0);
        else if (op.mode === "top") el.y = target;
        else if (op.mode === "bottom") el.y = target - (el.height ?? 0);
        else if (op.mode === "center-x") el.x = target - (el.width ?? 0) / 2;
        else el.y = target - (el.height ?? 0) / 2;
        changed.add(el.id);
      }
      break;
    }
    case "distribute": {
      const els = need(op.ids);
      if (els.length < 3) throw new Error("distribute needs at least 3 elements.");
      const axis = op.axis;
      const sorted = [...els].sort((a, b) => (axis === "x" ? center(a).cx - center(b).cx : center(a).cy - center(b).cy));
      const first = axis === "x" ? center(sorted[0]).cx : center(sorted[0]).cy;
      const lastEl = sorted[sorted.length - 1];
      const last = axis === "x" ? center(lastEl).cx : center(lastEl).cy;
      const step = (last - first) / (sorted.length - 1);
      sorted.forEach((el, i) => {
        const c = first + i * step;
        if (axis === "x") el.x = c - (el.width ?? 0) / 2;
        else el.y = c - (el.height ?? 0) / 2;
        changed.add(el.id);
      });
      break;
    }
    case "restyle": {
      if (op.strokeColor == null && op.backgroundColor == null && op.strokeWidth == null && op.roughness == null) {
        throw new Error("restyle needs at least one of strokeColor, backgroundColor, strokeWidth, roughness.");
      }
      for (const el of need(op.ids)) {
        if (op.strokeColor != null) el.strokeColor = op.strokeColor;
        if (op.backgroundColor != null) el.backgroundColor = op.backgroundColor;
        if (op.strokeWidth != null) el.strokeWidth = op.strokeWidth;
        if (op.roughness != null) el.roughness = op.roughness;
        changed.add(el.id);
      }
      break;
    }
    case "relabel": {
      const el = need([op.id])[0];
      const text = String(op.text).slice(0, 500);
      if (el.type === "text") el.text = text;
      else el.label = { ...((el.label as AnyEl | undefined) ?? {}), text };
      changed.add(el.id);
      break;
    }
    case "resize": {
      for (const el of need(op.ids)) {
        if (op.scale != null) {
          if (!Number.isFinite(op.scale) || op.scale <= 0) throw new Error("scale must be a positive number.");
          el.width = Math.max(10, Math.round((el.width ?? 100) * op.scale));
          el.height = Math.max(10, Math.round((el.height ?? 100) * op.scale));
        } else {
          if (op.width != null) el.width = Math.max(10, op.width);
          if (op.height != null) el.height = Math.max(10, op.height);
        }
        changed.add(el.id);
      }
      break;
    }
    case "group": {
      const els = need(op.ids);
      if (els.length < 2) throw new Error("group needs at least 2 elements.");
      const gid = `grp-${nextUid()}`;
      for (const el of els) {
        el.groupIds = [...(Array.isArray(el.groupIds) ? el.groupIds : []), gid];
        changed.add(el.id);
      }
      break;
    }
    case "connect": {
      const [from, to] = need([op.from, op.to]);
      const id = `edit-arrow-${nextUid()}`;
      const arrow = boundArrowSkeleton(
        { id: from.id, x: from.x ?? 0, y: from.y ?? 0, width: from.width ?? 100, height: from.height ?? 60 },
        { id: to.id, x: to.x ?? 0, y: to.y ?? 0, width: to.width ?? 100, height: to.height ?? 60 },
        id,
      );
      added.push(arrow);
      out.push(arrow);
      if (op.label) {
        const labelEl: AnyEl = {
          type: "text", id: `${id}-label`,
          x: ((from.x ?? 0) + (to.x ?? 0)) / 2, y: ((from.y ?? 0) + (to.y ?? 0)) / 2 - 24,
          text: String(op.label).slice(0, 200), fontSize: 14,
        };
        added.push(labelEl);
        out.push(labelEl);
      }
      break;
    }
    case "delete": {
      for (const el of need(op.ids)) {
        el.isDeleted = true;
        changed.add(el.id);
      }
      break;
    }
  }

  return { elements: out, added, changedIds: [...changed], summary: summarize(op, changed.size, added.length) };
}

function summarize(op: EditOp, changed: number, added: number): string {
  switch (op.op) {
    case "move": return `Moved ${changed} element(s) by (${op.dx}, ${op.dy}).`;
    case "align": return `Aligned ${changed} element(s): ${op.mode}.`;
    case "distribute": return `Distributed ${changed} element(s) along ${op.axis}.`;
    case "restyle": return `Restyled ${changed} element(s).`;
    case "relabel": return `Relabelled element ${op.id}.`;
    case "resize": return `Resized ${changed} element(s).`;
    case "group": return `Grouped ${changed} element(s).`;
    case "connect": return `Connected ${op.from} → ${op.to}${added > 1 ? " with a label" : ""}.`;
    case "delete": return `Will delete ${changed} element(s) — confirm to apply.`;
  }
}
