import { describe, expect, it } from "vitest";
import {
  boardToMarkdown,
  buildBackup,
  parseBackup,
  parseImportedMarkdown,
  serializeBackup,
  type BackupBoard,
} from "../backup";

const board: BackupBoard = {
  name: "Project Alpha",
  tags: ["work", "urgent"],
  canvas: { elements: [{ id: "e1", type: "image", fileId: "f1" }], files: { f1: { dataURL: "data:..." } } },
  note: "# Hello\n\n- [ ] task",
};

describe("backup JSON (#17)", () => {
  it("round-trips boards incl. canvas image files", () => {
    const parsed = parseBackup(serializeBackup(buildBackup([board], "2026-01-01T00:00:00Z")));
    expect(parsed.app).toBe("whiteboard");
    expect(parsed.boards[0].name).toBe("Project Alpha");
    expect(parsed.boards[0].canvas?.elements).toHaveLength(1);
    expect((parsed.boards[0].canvas?.files as any).f1.dataURL).toBe("data:...");
  });
  it("rejects garbage and foreign JSON with readable errors", () => {
    expect(() => parseBackup("{nope")).toThrow(/not valid JSON/);
    expect(() => parseBackup(JSON.stringify({ app: "other", version: 1, boards: [] }))).toThrow(/not recognised/);
    expect(() => parseBackup(JSON.stringify({ app: "whiteboard", version: 99, exported_at: "x", boards: [] }))).toThrow();
  });
  it("accepts a board with no canvas", () => {
    const parsed = parseBackup(serializeBackup(buildBackup([{ ...board, canvas: null }])));
    expect(parsed.boards[0].canvas).toBeNull();
  });
});

describe("markdown export/import (#17)", () => {
  it("exports title, tags and note", () => {
    const md = boardToMarkdown(board);
    expect(md.startsWith("# Project Alpha")).toBe(true);
    expect(md).toContain("#work #urgent");
    expect(md).toContain("- [ ] task");
  });
  it("imports title from H1 (else filename) and collects hashtags", () => {
    const a = parseImportedMarkdown("# My Title\n\nbody #Work #work #ideas", "file.md");
    expect(a.title).toBe("My Title");
    expect(a.body).not.toContain("# My Title");
    expect(a.tags).toEqual(["work", "ideas"]);
    const b = parseImportedMarkdown("no heading here", "My File.md");
    expect(b.title).toBe("My File");
    expect(b.body).toBe("no heading here");
  });
});
