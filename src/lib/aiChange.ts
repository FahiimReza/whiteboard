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
