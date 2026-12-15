import { beforeEach, describe, expect, it } from "vitest";
import { createStudySkill, loadStudy, studyKey } from "../study";
import type { SkillRunInput } from "../../types";

function inputFor(llm: (p: string) => Promise<string>, note: string, boardId = 1): SkillRunInput {
  const skill = createStudySkill();
  return {
    skill, mode: "practice", message: "quiz me",
    context: { note, canvasText: "", selection: null, boardNames: [] },
    boardId, llm,
  };
}

beforeEach(() => {
  // @ts-expect-error test shim for node env
  globalThis.localStorage ??= {
    _d: new Map(),
    getItem(k: string) { return this._d.has(k) ? this._d.get(k) : null; },
    setItem(k: string, v: string) { this._d.set(k, v); },
    removeItem(k: string) { this._d.delete(k); },
  };
  (globalThis.localStorage as any)._d.clear();
});

describe("study skill", () => {
  const note = "# Photosynthesis\nPlants convert sunlight into energy. Chlorophyll absorbs light.";

  it("generates quiz questions citing verbatim passages → VERIFIED", async () => {
    const llm = async () =>
      "Q: What do plants convert sunlight into?\nA: Energy\nC: Plants convert sunlight into energy.\nT: Photosynthesis\n\n" +
      "Q: What absorbs light?\nA: Chlorophyll\nC: Chlorophyll absorbs light.\nT: Chlorophyll";
    const skill = createStudySkill();
    const inp = inputFor(llm, note);
    const r = await skill.run(inp);
    expect(r.badge).toBe("VERIFIED");
    expect(r.badgeEvidence.join(" ")).toContain("2/2");
    const state = loadStudy(1);
    expect(state?.questions.length).toBe(2);
    expect(localStorage.getItem(studyKey(1))).toBeTruthy();
  });

  it("questions with fake citations → UNVERIFIED", async () => {
    const llm = async () =>
      "Q: Invented?\nA: Yes\nC: This passage does not exist in the note.\nT: Fake";
    const skill = createStudySkill();
    const inp = inputFor(llm, note);
    const r = await skill.run(inp);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.badgeEvidence.join(" ")).toContain("0/1");
  });

  it("verifier re-checks every citation", async () => {
    const llm = async () =>
      "Q: What do plants convert?\nA: Sunlight\nC: Plants convert sunlight into energy.\nT: Photo";
    const skill = createStudySkill();
    const inp = inputFor(llm, note);
    const r = await skill.run(inp);
    if (!skill.verifier) throw new Error("no verifier");
    const v = await skill.verifier(inp, r);
    expect(v.badge).toBe("VERIFIED");
  });

  it("empty note → UNVERIFIED, no change", async () => {
    const skill = createStudySkill();
    const inp = inputFor(async () => "", "");
    const r = await skill.run(inp);
    expect(r.change).toBeUndefined();
    expect(r.badge).toBe("UNVERIFIED");
  });

  it("unknown board has no study state", () => {
    expect(loadStudy(42)).toBeNull();
  });
});
