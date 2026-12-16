import { describe, expect, it } from "vitest";
import galleryData from "../../../qa/drawing/gallery.json";
import { DIAGRAM_KINDS, DiagramSpecSchema, type DiagramSpec } from "../copilot/diagram/types";
import { renderSpec } from "../copilot/diagram/render";
import { critiqueElements } from "../copilot/diagram/critique";
import type { AnyEl } from "../canvasElements";

/**
 * Drawing gallery (qa/drawing/gallery.json): 25 prompts spanning all 21
 * DiagramSpec kinds. Headless gate: every spec validates, renders to
 * non-empty skeletons with no dropped edges, and passes the programmatic
 * critique rubric (legible labels, fonts >= 12, bound arrows, no overlaps).
 * Live model-driven renders + screenshots are scored in qa/DRAWING_GALLERY.md.
 */
type GalleryCase = { id: string; title: string; prompt: string; spec: DiagramSpec };

const CASES = (galleryData as { cases: GalleryCase[] }).cases;

describe("drawing gallery (qa/drawing/gallery.json)", () => {
  it("has 25 cases with unique ids covering every diagram kind", () => {
    expect(CASES).toHaveLength(25);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(25);
    const kinds = new Set(CASES.map((c) => c.spec.kind));
    for (const k of DIAGRAM_KINDS) expect(kinds.has(k), `missing kind ${k}`).toBe(true);
  });

  for (const c of CASES) {
    it(`${c.id}: validates, renders clean, passes critique`, async () => {
      const spec = DiagramSpecSchema.parse(c.spec);
      expect(spec.kind).toBe(c.spec.kind);
      const result = await renderSpec(spec);
      expect(result.elements.length).toBeGreaterThan(0);
      expect(result.droppedEdges).toBe(0);

      const issues = critiqueElements(result.elements);
      const bad = issues.filter((i) => i.kind !== "overlap");
      expect(bad, JSON.stringify(bad)).toEqual([]);
      const overlaps = issues.filter((i) => i.kind === "overlap");
      // Venn sets intentionally overlap (allowOverlap) and are skipped by the
      // critic; anything else overlapping a shape is a real layout defect.
      expect(overlaps, JSON.stringify(overlaps)).toEqual([]);
    }, 60000);
  }

  it("case 24 formula element carries customData.latex and a registered file", async () => {
    const c = CASES.find((x) => x.id.startsWith("24"))!;
    const result = await renderSpec(DiagramSpecSchema.parse(c.spec));
    const img = result.elements.find((e) => e.type === "image") as AnyEl | undefined;
    expect(img).toBeTruthy();
    expect((img!.customData as { latex?: string })?.latex).toContain("sqrt");
    expect(Object.keys(result.files ?? {})).toHaveLength(1);
  }, 60000);

  it("case 25 illustration becomes a sanitized image element with a file", async () => {
    const c = CASES.find((x) => x.id.startsWith("25"))!;
    const result = await renderSpec(DiagramSpecSchema.parse(c.spec));
    const img = result.elements.find((e) => e.type === "image");
    expect(img).toBeTruthy();
    const files = result.files ?? {};
    expect(Object.keys(files)).toHaveLength(1);
    expect(JSON.stringify(files)).toContain("image/svg+xml");
  }, 60000);
});
