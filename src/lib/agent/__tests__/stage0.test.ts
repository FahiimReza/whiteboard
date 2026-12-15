/**
 * Stage 0 regression: "Create a flowchart for learning machine learning" on an
 * empty board in Auto mode must route to canvas, produce elements, and never
 * put model JSON into the note. Root causes covered: router mode-alias
 * rejection, draw-intent misroute, think-tag leakage, writing note guard.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { llmComplete } = vi.hoisted(() => ({ llmComplete: vi.fn() }));
vi.mock("@/lib/aiClient", () => ({ llmComplete }));

import { createRegistry } from "../registry";
import { createRouter, hasDrawIntent } from "../router";
import { createCanvasSkill } from "../skills/canvas";
import { createWritingSkill } from "../skills/writing";

const ML_FLOW = JSON.stringify({
  title: "Learning Machine Learning",
  layout: "flowchart",
  items: [
    { id: "start", label: "Learn Python and Math" },
    { id: "core", label: "Core ML Concepts" },
    { id: "practice", label: "Build Projects" },
  ],
  edges: [
    { from: "start", to: "core" },
    { from: "core", to: "practice" },
  ],
});

const emptyCtx = { note: "", canvasText: "", selection: null, boardNames: ["Board 1"] };

beforeEach(() => {
  llmComplete.mockReset();
});

describe("Stage 0 regression", () => {
  it("Auto flowchart request routes to canvas and builds elements (no note)", async () => {
    // Model answers with the human mode label — previously rejected by Zod.
    llmComplete.mockResolvedValueOnce(
      JSON.stringify({ skills: ["writing"], reason: "learning content", mode: "do it for me" }),
    );
    const canvas = createCanvasSkill();
    const registry = createRegistry([canvas, createWritingSkill()]);
    const router = createRouter(registry);

    const decision = await router.route(
      "Create a flowchart for learning machine learning",
      emptyCtx,
      ["canvas", "writing"],
    );
    expect(decision.fallback).toBe(false);
    expect(decision.mode).toBe("do");
    expect(decision.skills[0]).toBe("canvas");
    expect(hasDrawIntent("Create a flowchart for learning machine learning")).toBe(true);

    const result = await canvas.run({
      skill: canvas,
      mode: decision.mode ?? "do",
      message: "Create a flowchart for learning machine learning",
      context: emptyCtx,
      boardId: 1,
      llm: async () => `<think>think...</think>${ML_FLOW}`,
    });
    expect(result.change?.elements?.length).toBeGreaterThan(0);
    expect(result.change?.note).toBeUndefined();
  });

  it("writing skill refuses canvas-ops JSON as a note change", async () => {
    const writing = createWritingSkill();
    const result = await writing.run({
      skill: writing,
      mode: "do",
      message: "tighten this",
      context: { note: "Some note text about machine learning.", canvasText: "", selection: null, boardNames: [] },
      boardId: 1,
      llm: async () => ML_FLOW,
    });
    expect(result.change).toBeUndefined();
    expect(result.badgeEvidence.join(" ")).toContain("canvas-ops JSON");
  });
});
