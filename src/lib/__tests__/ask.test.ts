import { describe, expect, it } from "vitest";
import {
  buildAskContext,
  buildAskPrompt,
  excerptFor,
  extractiveAnswer,
  scoreDoc,
  tokenize,
  type RetrievedDoc,
} from "../ask";

const docs: RetrievedDoc[] = [
  { board_id: 1, name: "Alpha", content: "The login bug appears when the session token expires. Fix the login bug before Friday." },
  { board_id: 2, name: "Beta", content: "Grocery list: eggs, milk, coffee beans." },
  { board_id: 3, name: "Gamma", content: "Login page redesign notes. The expiry flow confuses users." },
];

describe("ask retrieval (#22)", () => {
  it("tokenizes and scores by term overlap", () => {
    expect(tokenize("Fix the LOGIN bug!")).toEqual(["fix", "the", "login", "bug"]);
    expect(scoreDoc("login bug", docs[0].content)).toBeGreaterThan(scoreDoc("login bug", docs[1].content));
    expect(scoreDoc("login bug", docs[1].content)).toBe(0);
  });
  it("excerpt centres on the first hit", () => {
    const ex = excerptFor("x".repeat(500) + "login here" + "y".repeat(500), "login", 10);
    expect(ex).toContain("login here");
  });
  it("context numbers sources with board names for [n] citations", () => {
    const ctx = buildAskContext(docs.slice(0, 2), "login bug");
    expect(ctx).toContain("[1] Board: Alpha");
    expect(ctx).toContain("[2] Board: Beta");
    const prompt = buildAskPrompt("what is the bug?", docs.slice(0, 1));
    expect(prompt).toContain("ONLY the sources");
    expect(prompt).toContain("[1] Board: Alpha");
  });
});

describe("extractive fallback (#22/#24)", () => {
  it("ranks matching docs first and cites board names", () => {
    const ans = extractiveAnswer("login bug", docs);
    expect(ans).toContain("Alpha");
    expect(ans.toLowerCase()).toContain("login");
    // non-matching doc must not outrank matches
    expect(ans.indexOf("Alpha")).toBeLessThan(ans.indexOf("Beta") === -1 ? 9999 : ans.indexOf("Beta"));
  });
  it("says so plainly when nothing matches", () => {
    expect(extractiveAnswer("quantum chromodynamics", docs)).toContain("No notes matched");
  });
});
