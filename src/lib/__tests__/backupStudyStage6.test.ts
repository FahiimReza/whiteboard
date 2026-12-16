/**
 * Stage 6 backup v2: study cards/topics ride along (additive), and older
 * backups without the field still parse with an empty study list.
 */
import { describe, expect, it } from "vitest";
import { buildBackup, parseBackup, serializeBackup, type BackupStudy } from "../backup";

const study: BackupStudy[] = [
  {
    board_name: "Bio",
    cards: [
      { front: "Q1?", back: "A1", citation: "passage one", topic: "Cells", due_at: 123, interval_d: 3, ease: 2.6, reps: 2 },
    ],
    topics: [{ topic: "Cells", misses: 2 }],
  },
];

describe("backup study (Stage 6)", () => {
  it("round-trips study data through serialize/parse", () => {
    const backup = buildBackup(
      [{ name: "Bio", tags: [], canvas: null, note: "n" }],
      "2026-01-01T00:00:00Z",
      [],
      [],
      study,
    );
    const parsed = parseBackup(serializeBackup(backup));
    expect(parsed.study).toEqual(study);
    expect(parsed.version).toBe(2);
  });

  it("older backup without study parses with an empty list", () => {
    const old = JSON.stringify({
      app: "whiteboard",
      version: 2,
      exported_at: "2026-01-01T00:00:00Z",
      boards: [{ name: "Bio", tags: [], canvas: null, note: "n" }],
    });
    const parsed = parseBackup(old);
    expect(parsed.study).toEqual([]);
    expect(parsed.chats).toEqual([]);
  });
});
