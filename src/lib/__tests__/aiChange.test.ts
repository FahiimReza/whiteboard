import { describe, expect, it } from "vitest";
import { UndoStack, summarizeChange, type BoardSnapshot } from "../aiChange";

const snap = (note: string, n = 1): BoardSnapshot => ({
  elements: Array.from({ length: n }, (_, i) => ({ id: `e${i}` })),
  files: {},
  note,
});

describe("UndoStack (#8/#21)", () => {
  it("undo returns the pre-AI snapshot atomically (elements + note together) and redo replays", () => {
    const stack = new UndoStack();
    const before = snap("draft", 2);
    stack.push(before);
    const after = snap("rewritten", 5);
    const restored = stack.undo(after)!;
    expect(restored.note).toBe("draft");
    expect(restored.elements).toHaveLength(2);
    const replayed = stack.redo(restored)!;
    expect(replayed.note).toBe("rewritten");
    expect(replayed.elements).toHaveLength(5);
  });
  it("a new push clears redo; empty undo/redo return null", () => {
    const stack = new UndoStack();
    expect(stack.undo(snap("x"))).toBeNull();
    expect(stack.redo(snap("x"))).toBeNull();
    stack.push(snap("a"));
    stack.undo(snap("b"));
    expect(stack.canRedo()).toBe(true);
    stack.push(snap("c"));
    expect(stack.canRedo()).toBe(false);
  });
  it("snapshots are deep-cloned (later mutation cannot corrupt history)", () => {
    const stack = new UndoStack();
    const s = snap("orig");
    stack.push(s);
    (s.elements[0] as any).id = "mutated";
    s.note = "mutated";
    const restored = stack.undo(snap("now"))!;
    expect(restored.note).toBe("orig");
    expect((restored.elements[0] as any).id).toBe("e0");
  });
  it("capacity evicts oldest entries", () => {
    const stack = new UndoStack(3);
    for (let i = 0; i < 6; i++) stack.push(snap(`n${i}`));
    expect(stack.undoDepth).toBe(3);
  });
});

describe("summarizeChange (#21 preview)", () => {
  it("reports element count and note delta", () => {
    const s = summarizeChange(
      { elementCount: 3, note: "abc" },
      { label: "X", elements: [1, 2, 3, 4, 5], note: "longer text", summary: "s" },
    );
    expect(s).toContain("3 → 5");
    expect(s).toContain("3 → 11");
  });
});
