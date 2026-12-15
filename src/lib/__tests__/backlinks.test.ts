import { describe, expect, it } from "vitest";
import {
  backlinksTo,
  extractHashtags,
  missingLinks,
  outgoingLinks,
  parseWikiLinks,
  resolveBoardName,
  type NoteMeta,
} from "../backlinks";

const notes: NoteMeta[] = [
  { board_id: 1, name: "Alpha", content: "see [[Beta]] and [[gamma board]] plus [[Missing]]" },
  { board_id: 2, name: "Beta", content: "back to [[Alpha]] #work" },
  { board_id: 3, name: "Gamma Board", content: "plain #work #ideas" },
];

describe("wikilinks (#12)", () => {
  it("parses deduped links in order, case-insensitively", () => {
    expect(parseWikiLinks("[[Beta]] [[beta]] [[Gamma Board]]")).toEqual(["Beta", "Gamma Board"]);
    expect(parseWikiLinks("no links here")).toEqual([]);
  });
  it("resolves by trimmed case-insensitive name", () => {
    expect(resolveBoardName(" gamma board ", notes)?.board_id).toBe(3);
    expect(resolveBoardName("nope", notes)).toBeNull();
  });
  it("outgoing excludes self and missing; missing listed separately", () => {
    expect(outgoingLinks(notes[0], notes).map((n) => n.board_id)).toEqual([2, 3]);
    expect(missingLinks(notes[0], notes)).toEqual(["Missing"]);
    expect(outgoingLinks(notes[1], notes).map((n) => n.board_id)).toEqual([1]);
  });
  it("backlinks find every note linking to a board", () => {
    expect(backlinksTo("Alpha", notes).map((n) => n.board_id)).toEqual([2]);
    expect(backlinksTo("Beta", notes).map((n) => n.board_id)).toEqual([1]);
    expect(backlinksTo("Gamma Board", notes).map((n) => n.board_id)).toEqual([1]);
  });
  it("extracts #hashtags from note text (#13 supplement)", () => {
    expect(extractHashtags("a #Work b #ideas #work end")).toEqual(["work", "ideas"]);
  });
});
