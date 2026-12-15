import { describe, expect, it } from "vitest";
import { createCanvasSkill } from "../canvas";
import type { SkillRunInput } from "../../types";

const FLOW = JSON.stringify({
  title: "Deploy",
  layout: "flowchart",
  items: [
    { id: "build", label: "Build" },
    { id: "test", label: "Test" },
    { id: "ship", label: "Ship" },
  ],
  edges: [
    { from: "build", to: "test" },
    { from: "test", to: "ship" },
  ],
});

function inputFor(
  llm: ((p: string) => Promise<string>) | undefined,
  patch: Partial<SkillRunInput> = {},
): SkillRunInput {
  const skill = createCanvasSkill();
  return {
    skill,
    mode: "do",
    message: "draw a flowchart of the deploy process on the canvas",
    context: { note: "", canvasText: "", selection: null, boardNames: [] },
    llm,
    ...patch,
  };
}

async function runWithVerifier(input: SkillRunInput) {
  const skill = createCanvasSkill();
  const r = await skill.run({ ...input, skill });
  return skill.verifier ? await skill.verifier({ ...input, skill }, r) : r;
}

describe("canvas skill", () => {
  it("builds flowchart rects + bound arrows from validated JSON", async () => {
    const r = await runWithVerifier(inputFor(async () => FLOW));
    expect(r.badge).toBe("UNVERIFIED");
    const els = (r.change?.elements ?? []) as Array<Record<string, any>>;
    const rects = els.filter((e) => e.type === "rectangle");
    const arrows = els.filter((e) => e.type === "arrow");
    expect(rects.map((e) => e.label?.text)).toContain("Build");
    const frame = els.find((e) => e.type === "frame");
    expect(frame?.name).toBe("Deploy");
    expect(frame?.children).toHaveLength(3);
    expect(arrows.length).toBe(2);
    for (const a of arrows) {
      expect(a.startBinding?.elementId).toBeTruthy();
      expect(a.endBinding?.elementId).toBeTruthy();
    }
    expect(r.badgeEvidence.join(" ")).toContain("Structure verified");
  });

  it("mindmap centers on the title and links every branch", async () => {
    const json = JSON.stringify({
      title: "Photosynthesis",
      layout: "mindmap",
      items: [
        { id: "light", label: "Sunlight" },
        { id: "water", label: "Water" },
      ],
      edges: [],
    });
    const r = await runWithVerifier(inputFor(async () => json, { message: "make a mind map" }));
    const els = (r.change?.elements ?? []) as Array<Record<string, any>>;
    expect(els.map((e) => e.label?.text)).toContain("Photosynthesis");
    expect(els.filter((e) => e.type === "arrow").length).toBe(2);
  });

  it("invalid JSON then valid JSON -> FAILED-AND-REPAIRED with repairs=1", async () => {
    let calls = 0;
    const llm = async () => (++calls === 1 ? "not json at all" : FLOW);
    const r = await runWithVerifier(inputFor(llm));
    expect(r.badge).toBe("FAILED-AND-REPAIRED");
    expect(r.repairs).toBe(1);
    expect(r.change?.elements?.length).toBeGreaterThan(0);
  });

  it("always-invalid JSON -> UNVERIFIED, no change", async () => {
    const r = await runWithVerifier(inputFor(async () => "sorry, no JSON here"));
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.change).toBeUndefined();
    expect(r.badgeEvidence.join(" ")).toContain("Invalid canvas JSON");
  });

  it("missing llm -> honest UNVERIFIED, no crash", async () => {
    const r = await runWithVerifier(inputFor(undefined));
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.change).toBeUndefined();
  });

  it("duplicate/self/reverse edges are dropped and counted", async () => {
    const json = JSON.stringify({
      layout: "flowchart",
      items: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
      edges: [
        { from: "a", to: "b" },
        { from: "b", to: "a" },
        { from: "a", to: "a" },
        { from: "a", to: "missing" },
      ],
    });
    const r = await runWithVerifier(inputFor(async () => json));
    const els = (r.change?.elements ?? []) as Array<Record<string, any>>;
    expect(els.filter((e) => e.type === "arrow").length).toBe(1);
    expect(r.badgeEvidence.join(" ")).toContain("3 duplicate/invalid");
  });

  it("check mode counts canvas text and proposes nothing", async () => {
    const r = await runWithVerifier(
      inputFor(async () => FLOW, {
        mode: "check",
        context: { note: "", canvasText: "one\ntwo", selection: null, boardNames: [] },
      }),
    );
    expect(r.change).toBeUndefined();
    expect(r.message).toContain("2 text item");
  });

  it("outline mode lists the plan without elements", async () => {
    const r = await runWithVerifier(inputFor(async () => FLOW, { mode: "outline" }));
    expect(r.change).toBeUndefined();
    expect(r.message).toContain("Build");
  });
});
