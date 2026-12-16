import { describe, expect, it } from "vitest";
import {
  DiagramSpecJsonSchema,
  DiagramSpecSchema,
  opsToSpec,
  type DiagramSpec,
} from "../copilot/diagram/types";
import { renderSpec } from "../copilot/diagram/render";
import { findFreeSpace, layoutDagre } from "../copilot/diagram/layout";
import {
  compileExpr,
  findExtrema,
  findRoots,
  renderChart,
  renderPlot,
  sampleFunction,
  splitSegments,
} from "../copilot/diagram/plots";
import { renderCircuit, renderFreeBody, renderGeometry, renderInclinedPlane } from "../copilot/diagram/geometry";
import { sanitizeSvg } from "../copilot/diagram/sanitizeSvg";
import { formulaElements } from "../copilot/diagram/formula";
import { applyCritiqueFixes, critiqueElements } from "../copilot/diagram/critique";
import { applyEditOp } from "../copilot/editTools";
import { parseCanvas, restoreArrowBindings, serializeCanvas, type AnyEl } from "../canvasElements";
import { createCanvasSkill } from "../agent/skills/canvas";
import type { SkillRunInput } from "../agent/types";

const SPECS: DiagramSpec[] = [
  { kind: "flowchart", title: "Deploy", nodes: [{ id: "a", label: "Build", shape: "start" }, { id: "b", label: "Test?", shape: "decision" }, { id: "c", label: "Ship", shape: "end" }], edges: [{ from: "a", to: "b" }, { from: "b", to: "c", label: "yes" }] },
  { kind: "mindmap", root: "Photosynthesis", branches: [{ label: "Sunlight", items: ["chlorophyll"] }, { label: "Water" }] },
  { kind: "sequence", title: "Login", actors: ["User", "App", "DB"], messages: [{ from: 0, to: 1, label: "submit" }, { from: 1, to: 2, label: "query" }, { from: 2, to: 0, label: "result" }] },
  { kind: "er", entities: [{ name: "Student", fields: ["id", "name"] }, { name: "Course", fields: ["code"] }], relations: [{ from: "Student", to: "Course", label: "enrolled in" }] },
  { kind: "class", classes: [{ name: "Animal", attributes: ["name"], methods: ["speak()"] }, { name: "Dog", attributes: ["breed"] }], relations: [{ from: "Dog", to: "Animal", rel: "inheritance" }] },
  { kind: "org", root: { label: "CEO", children: [{ label: "VP Eng", children: [{ label: "Dev" }] }, { label: "VP Ops" }] } },
  { kind: "timeline", events: [{ label: "Kickoff", date: "Jan" }, { label: "Launch", date: "Jun" }, { label: "Retro" }] },
  { kind: "gantt", title: "Plan", tasks: [{ label: "Design", start: 0, end: 3, progress: 1 }, { label: "Build", start: 2, end: 6, progress: 0.5 }] },
  { kind: "kanban", columns: [{ title: "To Do", cards: ["Task A"] }, { title: "Done", cards: ["Task B", "Task C"] }] },
  { kind: "table", headers: ["Name", "Score"], rows: [["Ana", "9"], ["Ben", "7"]] },
  { kind: "tree", root: { label: "Root", children: [{ label: "Left" }, { label: "Right", children: [{ label: "Right-1" }] }] } },
  { kind: "graph", nodes: [{ id: "x", label: "X" }, { id: "y", label: "Y" }, { id: "z", label: "Z" }], edges: [{ from: "x", to: "y" }, { from: "y", to: "z" }] },
  { kind: "venn", sets: [{ label: "A" }, { label: "B" }] },
  { kind: "concept", nodes: [{ id: "evaporation", label: "Evaporation" }, { id: "clouds", label: "Clouds" }], edges: [{ from: "evaporation", to: "clouds", label: "forms" }] },
  { kind: "matrix", rows: ["Row1"], cols: ["Col1", "Col2"], cells: [["a", "b"]] },
  { kind: "cycle", steps: ["Plan", "Do", "Review"] },
  { kind: "plot", functions: [{ expr: "x^2-4" }], xMin: -3, xMax: 3 },
  { kind: "chart", chartType: "bar", labels: ["A", "B"], values: [3, 7] },
  { kind: "geometry", points: { A: [0, 0], B: [4, 0], C: [0, 3] }, segments: [["A", "B"], ["B", "C"]], circles: [{ center: "A", r: 2 }] },
];

describe("DiagramSpec Zod fixtures (one per kind)", () => {
  it("all fixture specs parse", () => {
    for (const spec of SPECS) {
      const parsed = DiagramSpecSchema.safeParse(spec);
      expect(parsed.success, `${spec.kind}: ${parsed.success ? "" : parsed.error.issues.map((i) => i.message).join("; ")}`).toBe(true);
    }
  });

  it("rejects unknown kind and bad shapes", () => {
    expect(DiagramSpecSchema.safeParse({ kind: "nope" }).success).toBe(false);
    expect(DiagramSpecSchema.safeParse({ kind: "flowchart", nodes: [], edges: [] }).success).toBe(false);
    expect(DiagramSpecSchema.safeParse({ kind: "venn", sets: [{ label: "only" }] }).success).toBe(false);
  });

  it("derived strict JSON schema covers all kinds", () => {
    const schema = DiagramSpecJsonSchema as { anyOf: unknown[] };
    expect(schema.anyOf.length).toBe(21);
    // llama.cpp resolves "#/$defs/..." against the document root only and
    // rejects draft-2020-12 prefixItems tuples (live HTTP 500 otherwise).
    const text = JSON.stringify(schema);
    expect(text).not.toContain('"prefixItems"');
    expect(text).not.toContain('"items":false'); // boolean schemas: HTTP 500 in llama.cpp
    const defs = (schema as { $defs?: Record<string, unknown> }).$defs ?? {};
    for (const m of text.matchAll(/"\$ref":"#\/\$defs\/([^"]+)"/g)) {
      expect(defs, `$ref #/$defs/${m[1]} must exist at root`).toHaveProperty(m[1]);
    }
  });

  it("restoreArrowBindings re-attaches bindings dropped by conversion", () => {
    const skeletons: AnyEl[] = [
      { id: "n1", type: "rectangle", x: 0, y: 0, width: 100, height: 50 } as AnyEl,
      { id: "n2", type: "rectangle", x: 200, y: 0, width: 100, height: 50 } as AnyEl,
      {
        id: "a1", type: "arrow", x: 100, y: 25, points: [[0, 0], [100, 0]],
        startBinding: { elementId: "n1", focus: 0, gap: 1 },
        endBinding: { elementId: "n2", focus: 0, gap: 1 },
      } as AnyEl,
      {
        id: "a2", type: "arrow", x: 0, y: 0, points: [[0, 0], [10, 0]],
        startBinding: { elementId: "ghost", focus: 0, gap: 1 },
        endBinding: null,
      } as AnyEl,
    ];
    // Simulate converter output: bindings stripped.
    const converted: AnyEl[] = skeletons.map((e) =>
      e.type === "arrow" ? { ...e, startBinding: null, endBinding: null } : { ...e },
    );
    const out = restoreArrowBindings(converted, skeletons);
    const a1 = out.find((e) => e.id === "a1") as AnyEl;
    expect(a1.startBinding).toEqual({ elementId: "n1", focus: 0, gap: 1 });
    expect(a1.endBinding).toEqual({ elementId: "n2", focus: 0, gap: 1 });
    const a2 = out.find((e) => e.id === "a2") as AnyEl;
    expect(a2.startBinding).toBeNull(); // target missing: stays unbound
  });

  it("legacy ops migrate to specs", () => {
    const flow = opsToSpec({ layout: "flowchart", title: "T", items: [{ id: "a", label: "A" }], edges: [] });
    expect(flow.kind).toBe("flowchart");
    const mind = opsToSpec({ layout: "mindmap", title: "Topic", items: [{ id: "x", label: "X", detail: "d" }], edges: [] });
    expect(mind.kind).toBe("mindmap");
    if (mind.kind === "mindmap") {
      expect(mind.root).toBe("Topic");
      expect(mind.branches[0].label).toContain("d");
    }
    const cols = opsToSpec({ layout: "columns", items: [{ id: "a", label: "A" }], edges: [] });
    expect(cols.kind).toBe("kanban");
  });
});

describe("renderSpec invariants", () => {
  for (const spec of SPECS) {
    it(`${spec.kind}: elements built, arrows bound, no overlaps`, async () => {
      const r = await renderSpec(spec);
      expect(r.elements.length).toBeGreaterThan(0);
      const issues = critiqueElements(r.elements);
      const overlaps = issues.filter((i) => i.kind === "overlap");
      const unbound = issues.filter((i) => i.kind === "unbound-arrow");
      expect(overlaps, overlaps.map((o) => o.detail).join("; ")).toEqual([]);
      expect(unbound).toEqual([]);
    });
  }

  it("flowchart shapes follow node shapes (ellipse/diamond)", async () => {
    const r = await renderSpec(SPECS[0]);
    const types = r.elements.map((e) => e.type);
    expect(types).toContain("ellipse");
    expect(types).toContain("diamond");
    const frame = r.elements.find((e) => e.type === "frame");
    expect(frame?.name).toBe("Deploy");
    expect(frame?.children).toHaveLength(3);
  });

  it("handDrawn toggle sets roughness 1, default 0", async () => {
    const clean = await renderSpec(SPECS[0]);
    const rough = await renderSpec(SPECS[0], { handDrawn: true });
    const shapeOf = (els: AnyEl[]) => els.find((e) => e.type === "ellipse")!;
    expect(shapeOf(clean.elements).roughness).toBe(0);
    expect(shapeOf(rough.elements).roughness).toBe(1);
  });

  it("duplicate/self/missing edges dropped and counted", async () => {
    const r = await renderSpec({
      kind: "flowchart",
      nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
      edges: [
        { from: "a", to: "b" },
        { from: "b", to: "a" },
        { from: "a", to: "a" },
        { from: "a", to: "nope" },
      ],
    });
    expect(r.edges).toBe(1);
    expect(r.droppedEdges).toBe(3);
  });
});

describe("layout invariants", () => {
  it("dagre boxes are inside their union and non-overlapping", () => {
    const boxes = layoutDagre(
      [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }, { id: "c", label: "Gamma" }],
      [{ from: "a", to: "b" }, { from: "b", to: "c" }],
    );
    const list = [...boxes.values()];
    expect(list).toHaveLength(3);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlap).toBe(false);
      }
    }
  });

  it("findFreeSpace avoids existing boxes", () => {
    const existing = [{ x: 0, y: 0, w: 200, h: 100 }, { x: 260, y: 0, w: 200, h: 100 }];
    const spot = findFreeSpace(existing, { x: 0, y: 0 }, 150, 80);
    for (const b of existing) {
      const overlap = spot.x < b.x + b.w && spot.x + 150 > b.x && spot.y < b.y + b.h && spot.y + 80 > b.y;
      expect(overlap).toBe(false);
    }
  });
});

describe("plots: sampling, roots, extrema, asymptotes", () => {
  it("compileExpr rejects dangerous input", () => {
    expect(compileExpr("x+1")).not.toBeNull();
    expect(compileExpr("import(x)")).toBeNull();
    expect(compileExpr("x; process.exit()")).toBeNull();
  });

  it("roots of x^2-4 are ±2", () => {
    const ev = compileExpr("x^2-4");
    const roots = findRoots(ev, -3, 3);
    expect(roots).toHaveLength(2);
    expect(roots[0]).toBeCloseTo(-2, 3);
    expect(roots[1]).toBeCloseTo(2, 3);
  });

  it("extremum of x^2 is a min at 0", () => {
    const ev = compileExpr("x^2+1");
    const ext = findExtrema(ev, -2, 2);
    expect(ext.length).toBeGreaterThanOrEqual(1);
    expect(ext[0].kind).toBe("min");
    expect(ext[0].x).toBeCloseTo(0, 2);
  });

  it("1/x splits at the asymptote", () => {
    const ev = compileExpr("1/x");
    const samples = sampleFunction(ev, -2, 2, 200);
    const segs = splitSegments(samples, -3, 3);
    expect(segs.length).toBeGreaterThanOrEqual(2);
    for (const seg of segs) {
      for (const p of seg) expect(Math.abs(p.x)).toBeGreaterThan(0.005);
    }
  });

  it("renderPlot emits curve + root markers with correct root labels", () => {
    const { elements, roots } = renderPlot({ kind: "plot", functions: [{ expr: "x^2-4" }], xMin: -3, xMax: 3 });
    expect(roots["x^2-4"]).toHaveLength(2);
    expect(elements.some((e) => e.type === "freedraw")).toBe(true);
    const texts = elements.filter((e) => e.type === "text").map((e) => e.text);
    expect(texts).toContain("-2");
    expect(texts).toContain("2");
  });

  it("charts render for every chart type", () => {
    for (const chartType of ["bar", "line", "pie", "scatter", "histogram"] as const) {
      const spec: any = chartType === "scatter"
        ? { kind: "chart", chartType, points: [{ x: 1, y: 2 }, { x: 3, y: 5 }] }
        : { kind: "chart", chartType, labels: ["A", "B", "C"], values: [2, 5, 3] };
      const { elements } = renderChart(spec);
      expect(elements.length).toBeGreaterThan(3);
    }
  });
});

describe("geometry helpers", () => {
  it("renderGeometry draws points, segments, circle, angle arc", () => {
    const { elements } = renderGeometry({
      kind: "geometry",
      points: { A: [0, 0], B: [4, 0], C: [0, 3] },
      segments: [["A", "B"]],
      circles: [{ center: "A", r: 2 }],
      angles: [{ vertex: "A", a: "B", b: "C", label: "90°" }],
    });
    expect(elements.some((e) => e.type === "line")).toBe(true);
    expect(elements.some((e) => e.type === "ellipse")).toBe(true);
    expect(elements.some((e) => e.type === "freedraw")).toBe(true); // angle arc
    const texts = elements.filter((e) => e.type === "text").map((e) => e.text);
    expect(texts).toContain("90°");
  });

  it("free-body, inclined plane, circuit smoke", () => {
    expect(renderFreeBody([{ angleDeg: 90, magnitude: 2, label: "mg" }]).elements.length).toBeGreaterThan(2);
    expect(renderInclinedPlane(30).elements.some((e) => e.type === "line")).toBe(true);
    const ckt = renderCircuit(["battery", "resistor", "bulb"]);
    expect(ckt.elements.some((e) => e.type === "freedraw")).toBe(true); // resistor zigzag
    expect(ckt.elements.some((e) => e.type === "ellipse")).toBe(true); // bulb
  });
});

describe("SVG sanitizer attack fixtures", () => {
  it("strips script, handlers, javascript hrefs, foreignObject, external images", () => {
    const evil = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><circle cx="5" cy="5" r="4" onclick="x()"/><foreignObject><body>hi</body></foreignObject><image href="https://evil.example/x.png"/><a href="javascript:alert(3)"><rect x="1" y="1" width="9" height="9"/></a><path d="M0 0 L10 10" style="fill:url(https://evil.example)"/></svg>`;
    const clean = sanitizeSvg(evil);
    expect(clean).not.toBeNull();
    expect(clean).not.toContain("script");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("foreignObject");
    expect(clean).not.toContain("evil.example");
    expect(clean).toContain("circle");
    expect(clean).toContain("path");
  });

  it("keeps benign svg + local refs", () => {
    const ok = `<svg viewBox="0 0 100 100"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/></svg>`;
    const clean = sanitizeSvg(ok);
    expect(clean).toContain("linearGradient");
    expect(clean).toContain("url(#g)");
  });

  it("rejects DOCTYPE/ENTITY and non-svg", () => {
    expect(sanitizeSvg(`<!DOCTYPE svg [<!ENTITY x "y">]><svg></svg>`)).toBeNull();
    expect(sanitizeSvg("<div>hi</div>")).toBeNull();
  });
});

describe("formula elements (fake renderer)", () => {
  it("carry customData.latex through serialize/parse round-trip with files", async () => {
    const fake = async () => ({ svg: `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="30"><text>x^2</text></svg>`, width: 80, height: 30 });
    const { elements, files } = await formulaElements(["x^2+1"], { render: fake });
    expect(elements[0].type).toBe("image");
    expect((elements[0] as any).customData).toEqual({ latex: "x^2+1", kind: "formula" });
    const json = serializeCanvas(elements, files);
    const parsed = parseCanvas(json);
    expect((parsed.elements[0] as any).customData.latex).toBe("x^2+1");
    expect(Object.keys(parsed.files ?? {})).toHaveLength(1);
    const file = Object.values(parsed.files ?? {})[0] as any;
    expect(file.mimeType).toBe("image/svg+xml");
    expect(file.dataURL).toContain("data:image/svg+xml;base64,");
  });

  it("real mathjax renderer produces svg (vitest env)", async () => {
    const { elements, files } = await formulaElements(["x^2+1"]);
    expect(elements[0].type).toBe("image");
    expect(Object.keys(files)).toHaveLength(1);
  }, 30000);
});

describe("critique + deterministic fixer", () => {
  function seeded(): AnyEl[] {
    return [
      { type: "frame", id: "f", x: 0, y: 0, width: 300, height: 200, name: "T", children: ["a", "b"] },
      {
        type: "rectangle", id: "a", x: 10, y: 10, width: 150, height: 60,
        label: { text: "This is a very long label that will not fit in the box at all whatsoever", fontSize: 9 },
      },
      { type: "rectangle", id: "b", x: 100, y: 40, width: 150, height: 60, label: { text: "B", fontSize: 16 } },
      { type: "arrow", id: "arr", x: 0, y: 0, points: [[0, 0], [1, 1]], startBinding: { elementId: "ghost" }, endBinding: { elementId: "a" } },
    ];
  }

  it("detects overlap, overflow, small font, unbound arrow", () => {
    const issues = critiqueElements(seeded());
    const kinds = new Set(issues.map((i) => i.kind));
    expect(kinds.has("overlap")).toBe(true);
    expect(kinds.has("label-overflow")).toBe(true);
    expect(kinds.has("font-too-small")).toBe(true);
    expect(kinds.has("unbound-arrow")).toBe(true);
  });

  it("fixer wraps labels and bumps fonts (overflow/small cleared; overlap left to re-layout)", () => {
    const els = seeded();
    const fixed = applyCritiqueFixes(els, critiqueElements(els));
    const after = critiqueElements(fixed);
    expect(after.some((i) => i.kind === "label-overflow")).toBe(false);
    expect(after.some((i) => i.kind === "font-too-small")).toBe(false);
    expect(after.some((i) => i.kind === "overlap")).toBe(true); // honestly remaining
  });
});

describe("edit operations", () => {
  const base = (): AnyEl[] => [
    { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 50, label: { text: "A" }, groupIds: [] },
    { id: "b", type: "rectangle", x: 200, y: 80, width: 100, height: 50, label: { text: "B" }, groupIds: [] },
    { id: "c", type: "rectangle", x: 400, y: 30, width: 100, height: 50, label: { text: "C" }, groupIds: [] },
  ];

  it("move + align + distribute", () => {
    const moved = applyEditOp(base(), { op: "move", ids: ["a"], dx: 10, dy: 5 });
    expect(moved.elements.find((e) => e.id === "a")!.x).toBe(10);
    const aligned = applyEditOp(base(), { op: "align", ids: ["a", "b", "c"], mode: "top" });
    expect(new Set(aligned.elements.map((e) => e.y)).size).toBe(1);
    const dist = applyEditOp(base(), { op: "distribute", ids: ["a", "b", "c"], axis: "x" });
    const xs = dist.elements.map((e) => e.x).sort((x, y) => x - y);
    expect(xs[1] - xs[0]).toBe(xs[2] - xs[1]);
  });

  it("restyle, relabel, resize, group", () => {
    const r = applyEditOp(base(), { op: "restyle", ids: ["a"], backgroundColor: "#ffd43b", strokeWidth: 3 });
    expect(r.elements.find((e) => e.id === "a")!.backgroundColor).toBe("#ffd43b");
    const rel = applyEditOp(base(), { op: "relabel", id: "b", text: "Bee" });
    expect(rel.elements.find((e) => e.id === "b")!.label.text).toBe("Bee");
    const rs = applyEditOp(base(), { op: "resize", ids: ["c"], scale: 2 });
    expect(rs.elements.find((e) => e.id === "c")!.width).toBe(200);
    const g = applyEditOp(base(), { op: "group", ids: ["a", "b"] });
    const ga = g.elements.find((e) => e.id === "a")!;
    const gb = g.elements.find((e) => e.id === "b")!;
    expect(ga.groupIds).toEqual(gb.groupIds);
    expect(ga.groupIds.length).toBeGreaterThan(0);
  });

  it("connect adds a bound arrow; delete marks isDeleted; bad ids throw", () => {
    const c = applyEditOp(base(), { op: "connect", from: "a", to: "b", label: "link" });
    expect(c.added.some((e) => e.type === "arrow")).toBe(true);
    const d = applyEditOp(base(), { op: "delete", ids: ["a"] });
    expect(d.elements.find((e) => e.id === "a")!.isDeleted).toBe(true);
    expect(d.summary).toContain("confirm");
    expect(() => applyEditOp(base(), { op: "move", ids: ["ghost"], dx: 1, dy: 1 })).toThrow(/No such element/);
  });
});

describe("canvas skill on the DSL", () => {
  function inputFor(llm: (p: string) => Promise<string>): SkillRunInput {
    const skill = createCanvasSkill();
    return { skill, mode: "do", message: "draw something", context: { note: "", canvasText: "", selection: null, boardNames: [] }, llm };
  }

  it("builds a flowchart from a DiagramSpec reply", async () => {
    const skill = createCanvasSkill();
    const spec = JSON.stringify({
      kind: "flowchart", title: "Deploy",
      nodes: [{ id: "build", label: "Build" }, { id: "test", label: "Test" }],
      edges: [{ from: "build", to: "test" }],
    });
    const r = await skill.run(inputFor(async () => spec));
    expect(r.change?.elements?.length).toBeGreaterThan(0);
    const els = r.change!.elements as AnyEl[];
    expect(els.some((e) => e.type === "arrow")).toBe(true);
    expect(r.badgeEvidence.join(" ")).toContain("DiagramSpec");
  });

  it("evil illustration svg is rejected honestly (no change)", async () => {
    const skill = createCanvasSkill();
    const spec = JSON.stringify({
      kind: "illustration",
      svg: `<svg onload="alert(1)"><script>alert(2)</script></svg>`,
    });
    const r = await skill.run(inputFor(async () => spec));
    expect(r.change).toBeUndefined();
    expect(r.message).toContain("sanitizer");
  });

  it("benign illustration becomes an image element with files", async () => {
    const skill = createCanvasSkill();
    const spec = JSON.stringify({
      kind: "illustration",
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80" viewBox="0 0 100 80"><circle cx="50" cy="40" r="30" fill="#1971c2"/></svg>`,
    });
    const r = await skill.run(inputFor(async () => spec));
    expect(r.change?.elements?.length).toBeGreaterThan(0);
    expect(r.change?.files).toBeTruthy();
    expect((r.change!.elements as AnyEl[]).some((e) => e.type === "image")).toBe(true);
  });
});
