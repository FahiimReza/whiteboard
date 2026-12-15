import { beforeEach, describe, expect, it, vi } from "vitest";

const { llmComplete } = vi.hoisted(() => ({ llmComplete: vi.fn() }));
vi.mock("@/lib/aiClient", () => ({ llmComplete }));

import { createRegistry } from "../registry";
import { createRouter, hasDrawIntent, normalizeMode } from "../router";
import { createMathSkill } from "../skills/math";
import { createWritingSkill } from "../skills/writing";
import { createDataSkill } from "../skills/data";
import { createStudySkill } from "../skills/study";
import { createCanvasSkill } from "../skills/canvas";

const ctx = {
  note: "2x + 4 = 12",
  canvasText: "",
  selection: null,
  boardNames: ["Board 1"],
};

function setup() {
  const registry = createRegistry([createMathSkill(), createWritingSkill(), createDataSkill(), createStudySkill()]);
  return { registry, router: createRouter(registry) };
}

beforeEach(() => {
  llmComplete.mockReset();
  // @ts-expect-error test shim for node env
  globalThis.localStorage ??= {
    _d: new Map(),
    getItem(k: string) { return this._d.has(k) ? this._d.get(k) : null; },
    setItem(k: string, v: string) { this._d.set(k, v); },
    removeItem(k: string) { this._d.delete(k); },
  };
  (globalThis.localStorage as any)._d.clear();
});

describe("router", () => {
  it("uses model JSON to pick a skill", async () => {
    llmComplete.mockResolvedValueOnce(JSON.stringify({ skills: ["math"], reason: "equation", mode: "do" }));
    const { router } = setup();
    const d = await router.route("solve the rest", ctx, ["math", "writing"]);
    expect(d.skills).toEqual(["math"]);
    expect(d.fallback).toBe(false);
  });

  it("falls back to keyword heuristic when model output is invalid", async () => {
    llmComplete.mockResolvedValueOnce("not json at all");
    const { router } = setup();
    const d = await router.route("solve the equation 2x + 4 = 12", ctx, ["math", "writing", "data", "study"]);
    expect(d.fallback).toBe(true);
    expect(d.skills).toContain("math");
  });

  it("falls back when model throws (unavailable)", async () => {
    llmComplete.mockRejectedValueOnce(new Error("sidecar down"));
    const { router } = setup();
    const d = await router.route("quiz me", { ...ctx, note: "Photosynthesis notes" }, ["math", "writing", "data", "study"]);
    expect(d.fallback).toBe(true);
    expect(d.skills).toContain("study");
  });

  it("no skills enabled → general", async () => {
    const { router } = setup();
    const d = await router.route("anything", ctx, []);
    expect(d.skills).toEqual(["general"]);
  });

  it("filters invalid skill ids from model output", async () => {
    llmComplete.mockResolvedValueOnce(JSON.stringify({ skills: ["nonexistent", "math"], reason: "x", mode: "do" }));
    const { router } = setup();
    const d = await router.route("solve", ctx, ["math"]);
    expect(d.skills).toEqual(["math"]);
  });

  it("off-topic message → general fallback", async () => {
    llmComplete.mockRejectedValueOnce(new Error("down"));
    const { router } = setup();
    const d = await router.route("what is the capital of France", ctx, ["math", "writing"]);
    // context note has an equation → math scores; but with empty context → general
    const d2 = await router.route("what is the capital of France", { note: "", canvasText: "", selection: null, boardNames: [] }, ["math", "writing"]);
    expect(d2.skills).toEqual(["general"]);
    void d;
  });

  it("normalizes human mode labels instead of falling back (Stage 0 bug)", async () => {
    // Live-probe shape: model echoes "do it for me" verbatim from the prompt.
    llmComplete.mockResolvedValueOnce(
      JSON.stringify({ skills: ["canvas"], reason: "wants a flowchart", mode: "do it for me" }),
    );
    const registry = createRegistry([createCanvasSkill()]);
    const router = createRouter(registry);
    const d = await router.route("Create a flowchart for learning machine learning", { note: "", canvasText: "", selection: null, boardNames: [] }, ["canvas"]);
    expect(d.skills).toEqual(["canvas"]);
    expect(d.mode).toBe("do");
    expect(d.fallback).toBe(false);
  });

  it("draw intent overrides a writing route (Stage 0 bug)", async () => {
    llmComplete.mockResolvedValueOnce(JSON.stringify({ skills: ["writing"], reason: "prose", mode: "do" }));
    const registry = createRegistry([createCanvasSkill(), createWritingSkill()]);
    const router = createRouter(registry);
    const d = await router.route("Create a flowchart for learning machine learning", { note: "some notes", canvasText: "", selection: null, boardNames: [] }, ["canvas", "writing"]);
    expect(d.skills[0]).toBe("canvas");
  });

  it("parses think-wrapped router JSON", async () => {
    llmComplete.mockResolvedValueOnce(`<think>routing…</think>{"skills":["canvas"],"reason":"draw"}`);
    const registry = createRegistry([createCanvasSkill()]);
    const router = createRouter(registry);
    const d = await router.route("draw a diagram", { note: "", canvasText: "", selection: null, boardNames: [] }, ["canvas"]);
    expect(d.fallback).toBe(false);
    expect(d.skills).toContain("canvas");
  });

  it("normalizeMode + hasDrawIntent units", () => {
    expect(normalizeMode("do it for me")).toBe("do");
    expect(normalizeMode("hint only")).toBe("hint");
    expect(normalizeMode("check my work")).toBe("check");
    expect(normalizeMode("something else")).toBeUndefined();
    expect(normalizeMode(undefined)).toBeUndefined();
    expect(hasDrawIntent("Create a flowchart for learning machine learning")).toBe(true);
    expect(hasDrawIntent("tighten my paragraph")).toBe(false);
  });
});
