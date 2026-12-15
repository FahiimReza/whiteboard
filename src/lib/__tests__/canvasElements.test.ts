import { describe, expect, it } from "vitest";
import {
  applyStrokeWidthToElements,
  boundArrowSkeleton,
  linkBoundElements,
  parseCanvas,
  presentationSteps,
  serializeCanvas,
  stickySkeleton,
  templateSkeletons,
  TEMPLATE_IDS,
  type Rect,
} from "../canvasElements";

const a: Rect = { id: "a", x: 0, y: 0, width: 100, height: 50 };
const b: Rect = { id: "b", x: 300, y: 100, width: 100, height: 50 };

describe("bound arrows (#2)", () => {
  it("arrow carries start/end bindings and relative points", () => {
    const arrow = boundArrowSkeleton(a, b, "arr");
    expect(arrow.startBinding.elementId).toBe("a");
    expect(arrow.endBinding.elementId).toBe("b");
    expect(arrow.points).toEqual([
      [0, 0],
      [200, 100],
    ]);
  });
  it("linkBoundElements registers arrow on both endpoints, idempotently", () => {
    const els = linkBoundElements([
      { id: "a", type: "rectangle", boundElements: [] },
      { id: "b", type: "rectangle" },
      { id: "arr", type: "arrow", startBinding: { elementId: "a" }, endBinding: { elementId: "b" } },
    ]);
    const once = JSON.stringify(els);
    linkBoundElements(els);
    expect(JSON.stringify(els)).toBe(once);
    expect(els[0].boundElements).toEqual([{ type: "arrow", id: "arr" }]);
    expect(els[1].boundElements).toEqual([{ type: "arrow", id: "arr" }]);
  });
  it("sticky skeleton is a labelled rectangle", () => {
    const s = stickySkeleton(10, 20, "hi", "s1");
    expect(s.type).toBe("rectangle");
    expect(s.label.text).toBe("hi");
  });
});

describe("templates (#5)", () => {
  it("every template yields unique ids, a frame, and >=5 elements", () => {
    for (const t of TEMPLATE_IDS) {
      const els = templateSkeletons(t, "u1");
      const ids = els.map((e) => e.id);
      expect(new Set(ids).size, t).toBe(ids.length);
      expect(els.some((e) => e.type === "frame"), t).toBe(true);
      expect(els.length, t).toBeGreaterThanOrEqual(5);
    }
  });
  it("flowchart + mindmap arrows reference existing node ids", () => {
    for (const t of ["flowchart", "mindmap"] as const) {
      const els = templateSkeletons(t, "u2");
      const ids = new Set(els.map((e) => e.id));
      for (const el of els.filter((e) => e.type === "arrow")) {
        expect(ids.has(el.startBinding.elementId), `${t} start`).toBe(true);
        expect(ids.has(el.endBinding.elementId), `${t} end`).toBe(true);
      }
    }
  });
  it("kanban has To Do / Doing / Done, retro has its three columns", () => {
    const texts = (els: any[]) => els.map((e) => e.label?.text ?? e.text).filter(Boolean).join(" | ");
    expect(texts(templateSkeletons("kanban", "u"))).toContain("To Do");
    expect(texts(templateSkeletons("kanban", "u"))).toContain("Doing");
    expect(texts(templateSkeletons("kanban", "u"))).toContain("Done");
    expect(texts(templateSkeletons("retro", "u"))).toContain("Went well");
    expect(texts(templateSkeletons("retro", "u"))).toContain("To improve");
  });
});

describe("presentation steps (#6)", () => {
  it("orders frames by y then x and skips deleted", () => {
    const steps = presentationSteps([
      { id: "f2", type: "frame", name: "Second", x: 900, y: 0, width: 800, height: 600 },
      { id: "f1", type: "frame", name: "First", x: 0, y: 0, width: 800, height: 600 },
      { id: "fx", type: "frame", name: "Gone", x: 0, y: 999, width: 10, height: 10, isDeleted: true },
    ]);
    expect(steps.map((s) => s.name)).toEqual(["First", "Second"]);
  });
  it("falls back to bounding box with no frames", () => {
    const steps = presentationSteps([
      { id: "e1", type: "rectangle", x: 100, y: 50, width: 200, height: 100 },
      { id: "e2", type: "text", x: 400, y: 300, width: 50, height: 20 },
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0].x).toBe(100);
    expect(steps[0].width).toBe(350);
  });
});

describe("canvas persistence incl. image files (#4)", () => {
  it("serializeCanvas keeps files and parseCanvas restores them", () => {
    const json = serializeCanvas([{ id: "img1", type: "image", fileId: "f1" }], {
      f1: { mimeType: "image/png", id: "f1", created: 1, dataURL: "data:image/png;base64,AAA" },
    });
    const parsed = parseCanvas(json);
    expect(parsed.elements).toHaveLength(1);
    expect((parsed.files as any).f1.dataURL).toContain("base64");
  });
  it("parseCanvas tolerates corrupt/legacy payloads", () => {
    expect(parseCanvas("{nope").elements).toEqual([]);
    expect(parseCanvas(JSON.stringify({ elements: "x" })).elements).toEqual([]);
    expect(parseCanvas(null).elements).toEqual([]);
  });
  it("applyStrokeWidthToElements rewrites only selected live elements", () => {
    const els = [
      { id: "a", strokeWidth: 2 },
      { id: "b", strokeWidth: 2 },
      { id: "c", strokeWidth: 2, isDeleted: true },
    ];
    const out = applyStrokeWidthToElements(els, new Set(["a", "c"]), 6);
    expect(out[0].strokeWidth).toBe(6);
    expect(out[1].strokeWidth).toBe(2);
    expect(out[2].strokeWidth).toBe(2);
    expect(els[0].strokeWidth).toBe(2);
  });
  it("applyStrokeWidthToElements returns input untouched when nothing selected", () => {
    const els = [{ id: "a", strokeWidth: 1.5 }];
    expect(applyStrokeWidthToElements(els, new Set(), 8)).toBe(els);
  });
});
