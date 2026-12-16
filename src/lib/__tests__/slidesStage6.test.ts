/**
 * Stage 6 slides: deck builder invariants (1280×720 frames in a row,
 * children bound inside frames, Present order = x order), quiz answers
 * never on slides, append-only speaker-notes appendix, and the skill's
 * JSON parse/repair behavior with a FakeLLM.
 */
import { describe, expect, it } from "vitest";
import {
  SLIDE_GAP,
  SLIDE_H,
  SLIDE_W,
  buildDeckElements,
  clampDeck,
  requestedSlideCount,
  speakerNotesAppendix,
  type DeckSpec,
} from "../copilot/slides";
import { presentationSteps } from "../canvasElements";
import { createSlidesSkill } from "../agent/skills/slides";
import type { SkillRunInput } from "../agent/types";

const deck: DeckSpec = {
  title: "The Water Cycle",
  slides: [
    { heading: "Evaporation", bullets: ["Sun heats surface water", "Water becomes vapour"], speakerNote: "Ask where the vapour goes next." },
    { heading: "Condensation", bullets: ["Vapour cools high up", "Clouds form"], formula: "H_2O(g) \\rightarrow H_2O(l)" },
    { heading: "Precipitation", bullets: ["Rain falls"], diagram: "cloud with rain arrows" },
  ],
  quiz: [
    { question: "How do clouds form?", answer: "Vapour cools and condenses" },
    { question: "What drives evaporation?", answer: "The sun's heat" },
  ],
};

const fakeRender = async () => ({ svg: "<svg></svg>", width: 2000, height: 200 });

describe("deck builder", () => {
  it("builds 1280×720 frames in a row with children bound inside", async () => {
    const { elements, frameIds, files } = await buildDeckElements(deck, { prefix: "t", render: fakeRender });
    expect(frameIds.length).toBe(4); // 3 content slides + quiz slide
    const frames = elements.filter((e) => e.type === "frame");
    expect(frames.length).toBe(4);
    for (const [i, f] of frames.entries()) {
      expect(f.width).toBe(SLIDE_W);
      expect(f.height).toBe(SLIDE_H);
      expect(f.x).toBe(i * (SLIDE_W + SLIDE_GAP));
      expect(f.y).toBe(0);
    }
    const byId = new Map(elements.map((e) => [String(e.id), e]));
    for (const f of frames) {
      const children = (f.children ?? []) as string[];
      expect(children.length).toBeGreaterThan(0);
      for (const cid of children) {
        const child = byId.get(cid);
        expect(child, `child ${cid} exists`).toBeTruthy();
        expect(child!.x).toBeGreaterThanOrEqual(f.x);
        expect(child!.y).toBeGreaterThanOrEqual(f.y);
        expect(child!.x).toBeLessThan(f.x + SLIDE_W);
        expect(child!.y).toBeLessThan(f.y + SLIDE_H);
      }
    }
    // Formula image clamped to the frame's inner width + file registered.
    const formulaEls = elements.filter((e) => e.customData?.kind === "formula");
    expect(formulaEls.length).toBe(1);
    expect(formulaEls[0].width).toBeLessThanOrEqual(SLIDE_W - 112);
    expect(Object.keys(files).length).toBe(1);
  });

  it("presentationSteps walks frames in spec order (heading names)", async () => {
    const { elements } = await buildDeckElements(deck, { prefix: "t2", render: fakeRender });
    const steps = presentationSteps(elements);
    expect(steps.map((s) => s.name)).toEqual(["Evaporation", "Condensation", "Precipitation", "Quiz"]);
  });

  it("quiz answers never appear on slide elements; appendix holds them", async () => {
    const { elements } = await buildDeckElements(deck, { prefix: "t3", render: fakeRender });
    const slideText = elements.map((e) => String(e.text ?? e.name ?? "")).join("\n");
    for (const q of deck.quiz ?? []) expect(slideText).not.toContain(q.answer);
    expect(slideText).toContain("How do clouds form?");
    const appendix = speakerNotesAppendix(deck);
    expect(appendix).toContain("## Speaker notes — The Water Cycle");
    expect(appendix).toContain("Ask where the vapour goes next.");
    expect(appendix).toContain("## Quiz answers — The Water Cycle");
    expect(appendix).toContain("Answer: Vapour cools and condenses");
  });

  it("clampDeck shorter slices slides, bullets, quiz", () => {
    const clamped = clampDeck({ ...deck, slides: [...deck.slides, ...deck.slides, ...deck.slides] }, "shorter");
    expect(clamped.slides.length).toBe(4);
    expect(clamped.slides[0].bullets.length).toBeLessThanOrEqual(4);
    expect(clamped.quiz?.length).toBe(2);
  });

  it("requestedSlideCount parses counts and rejects out-of-range", () => {
    expect(requestedSlideCount("Explain the water cycle as 6 slides")).toBe(6);
    expect(requestedSlideCount("make slides please")).toBeUndefined();
    expect(requestedSlideCount("99 slides")).toBeUndefined();
  });
});

function skillInput(llm: (p: string) => Promise<string>, message: string, note = ""): SkillRunInput {
  const skill = createSlidesSkill();
  return {
    skill,
    mode: "do",
    message,
    context: { note, canvasText: "", selection: null, boardNames: [] },
    boardId: 1,
    llm,
  };
}

const deckJson = JSON.stringify({
  title: "Fractions",
  slides: [
    { heading: "What is a fraction?", bullets: ["Part of a whole", "1/2 means one of two equal parts"], speakerNote: "Draw a circle split in two." },
    { heading: "Adding fractions", bullets: ["Same denominator first"] },
  ],
});

describe("slides skill", () => {
  it("builds a deck proposal; speaker notes append-only to the note", async () => {
    const skill = createSlidesSkill();
    const inp = skillInput(async () => deckJson, "Make a deck about fractions", "My existing note.");
    const r = await skill.run(inp);
    if (!skill.verifier) throw new Error("no verifier");
    const v = await skill.verifier(inp, r);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.change?.elements?.length).toBeGreaterThanOrEqual(6);
    expect(r.change?.note?.startsWith("My existing note.")).toBe(true);
    expect(r.change?.note).toContain("## Speaker notes — Fractions");
    expect(v.badgeEvidence.join(" ")).toContain("Structure verified");
  });

  it("quiz-at-end: questions on the last slide, answers only in the note", async () => {
    const withQuiz = JSON.stringify({
      ...JSON.parse(deckJson),
      quiz: [{ question: "What does 1/2 mean?", answer: "One of two equal parts" }],
    });
    const skill = createSlidesSkill();
    const inp = skillInput(async () => withQuiz, "Make a fractions deck with a quiz at the end", "");
    const r = await skill.run(inp);
    const labels = ((r.change?.elements ?? []) as any[]).map((e) => String(e.text ?? e.name ?? "")).join("\n");
    expect(labels).toContain("Quiz");
    expect(labels).toContain("What does 1/2 mean?");
    expect(labels).not.toContain("One of two equal parts");
    expect(r.change?.note).toContain("Answer: One of two equal parts");
  });

  it("invalid JSON twice → no change proposed", async () => {
    const skill = createSlidesSkill();
    const inp = skillInput(async () => "not json at all", "Make slides about gravity");
    const r = await skill.run(inp);
    expect(r.change).toBeUndefined();
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.badgeEvidence.join(" ")).toContain("failed validation twice");
  });

  it("repairs once then succeeds → FAILED-AND-REPAIRED, repairs=1", async () => {
    let calls = 0;
    const skill = createSlidesSkill();
    const inp = skillInput(async () => (++calls === 1 ? "{broken" : deckJson), "Make a deck about fractions");
    const r = await skill.run(inp);
    expect(r.repairs).toBe(1);
    expect(r.badge).toBe("FAILED-AND-REPAIRED");
    expect(r.change).toBeTruthy();
  });
});
