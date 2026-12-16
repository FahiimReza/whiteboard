/**
 * App-level undo/redo + AI proposal types (#8, #21).
 * A snapshot captures everything an AI action can touch — canvas elements,
 * embedded image files, and the note — so one undo reverses one AI action
 * atomically. Pure logic here is unit-tested; App.tsx does the Excalidraw
 * and persistence I/O.
 */

export type BoardSnapshot = {
  elements: unknown[];
  files: Record<string, unknown>;
  note: string;
};

export type ProposedChange = {
  label: string;
  /** Full replacement element list (already converted), when canvas changes. */
  elements?: unknown[];
  /** Embedded image files (fileId → BinaryFileData) new elements reference (Stage 4 formulas/SVG). */
  files?: Record<string, unknown>;
  /** Full replacement note text, when the note changes. */
  note?: string;
  /** Human-readable one-liner for the preview dialog. */
  summary: string;
};

export class UndoStack {
  private undoStack: BoardSnapshot[] = [];
  private redoStack: BoardSnapshot[] = [];
  constructor(private capacity = 50) {}

  get undoDepth(): number {
    return this.undoStack.length;
  }
  get redoDepth(): number {
    return this.redoStack.length;
  }
  canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Record the pre-change state. Any new change invalidates redo. */
  push(snapshot: BoardSnapshot): void {
    this.undoStack.push(cloneSnapshot(snapshot));
    if (this.undoStack.length > this.capacity) this.undoStack.shift();
    this.redoStack = [];
  }

  /** Pop the state to restore for undo, remembering `current` for redo. */
  undo(current: BoardSnapshot): BoardSnapshot | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push(cloneSnapshot(current));
    if (this.redoStack.length > this.capacity) this.redoStack.shift();
    return cloneSnapshot(prev);
  }

  redo(current: BoardSnapshot): BoardSnapshot | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(cloneSnapshot(current));
    if (this.undoStack.length > this.capacity) this.undoStack.shift();
    return cloneSnapshot(next);
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}

export function cloneSnapshot(s: BoardSnapshot): BoardSnapshot {
  return {
    elements: JSON.parse(JSON.stringify(s.elements)) as unknown[],
    files: JSON.parse(JSON.stringify(s.files)) as Record<string, unknown>,
    note: s.note,
  };
}

/** One-line preview summary: element counts and/or note size delta. */
export function summarizeChange(
  before: { elementCount: number; note: string },
  proposed: ProposedChange,
): string {
  const parts: string[] = [];
  if (proposed.elements) {
    parts.push(`Canvas elements: ${before.elementCount} → ${proposed.elements.length}`);
  }
  if (proposed.note != null) {
    parts.push(`Note: ${before.note.length} → ${proposed.note.length} characters`);
  }
  return parts.join(" · ") || proposed.summary;
}

export type ChangeClass = { additive: boolean; reasons: string[] };

export type ApplyMode = "ask" | "auto";

/** Auto-apply only in auto mode with an additive change; destructive always asks. */
export function decideApply(mode: ApplyMode, cls: ChangeClass): "apply" | "ask" {
  return mode === "auto" && cls.additive ? "apply" : "ask";
}

/**
 * Additive-vs-destructive classification (AI Co-Pilot v2 Stage 2): a change
 * may auto-apply only when it introduces exclusively NEW element ids
 * (existing elements present and byte-identical) and the note change is
 * append-only (old text is a prefix of the new text). Any modification,
 * deletion, relabel, restyle, or note replacement forces Ask-first.
 * Pure — unit-tested with fixtures.
 */
export function classifyChange(before: BoardSnapshot, proposed: ProposedChange): ChangeClass {
  const reasons: string[] = [];
  let additive = true;
  if (proposed.elements) {
    const beforeById = new Map<string, unknown>();
    for (const el of before.elements) {
      const id = (el as { id?: unknown })?.id;
      if (typeof id === "string") beforeById.set(id, el);
    }
    const proposedIds = new Set<string>();
    for (const el of proposed.elements) {
      const id = (el as { id?: unknown })?.id;
      if (typeof id !== "string") continue;
      proposedIds.add(id);
      const prev = beforeById.get(id);
      if (prev !== undefined && JSON.stringify(prev) !== JSON.stringify(el)) {
        additive = false;
        reasons.push("modifies existing elements");
        break;
      }
    }
    if (additive) {
      for (const id of beforeById.keys()) {
        if (!proposedIds.has(id)) {
          additive = false;
          reasons.push("removes existing elements");
          break;
        }
      }
    }
  }
  if (proposed.note != null && !proposed.note.startsWith(before.note)) {
    additive = false;
    reasons.push("replaces the note (not append-only)");
  }
  if (!proposed.elements?.length && proposed.note == null) {
    additive = false;
    reasons.push("empty change");
  }
  return { additive, reasons };
}
