import { describe, expect, it } from "vitest";
import { createDataSkill, parseNumberList, parseTable } from "../data";
import type { SkillRunInput } from "../../types";

describe("parseTable", () => {
  it("parses a markdown table, skipping separator row", () => {
    const md = "| Item | Cost |\n| --- | --- |\n| A | 10 |\n| B | 20 |\n| C | 30 |";
    const rows = parseTable(md);
    expect(rows.length).toBe(4);
    expect(rows[0]).toEqual(["Item", "Cost"]);
    expect(rows[1]).toEqual(["A", "10"]);
  });

  it("ignores non-table lines", () => {
    const md = "Hello\n| A | 1 |\nworld";
    const rows = parseTable(md);
    expect(rows).toEqual([["A", "1"]]);
  });
});

describe("parseNumberList", () => {
  it("extracts numbers from comma/newline lists", () => {
    expect(parseNumberList("10, 20, 30")).toEqual([10, 20, 30]);
    expect(parseNumberList("5\n6\n7")).toEqual([5, 6, 7]);
  });

  it("keeps the first number after a label colon (Stage 7 false-VERIFIED regression)", () => {
    expect(parseNumberList("Measurements: 2, 4, 9")).toEqual([2, 4, 9]);
    expect(parseNumberList("Measurements: 2, 4, 9.")).toEqual([2, 4, 9]);
  });

  it("handles bullet lists", () => {
    expect(parseNumberList("- 2\n- 4\n- 9")).toEqual([2, 4, 9]);
    expect(parseNumberList("* 2, 4, 9")).toEqual([2, 4, 9]);
  });
});

function inputFor(message: string, note: string): SkillRunInput {
  const skill = createDataSkill();
  return { skill, mode: "do", message, context: { note, canvasText: "", selection: null, boardNames: [] } };
}

describe("data skill", () => {
  const table = "| Item | Cost |\n| --- | --- |\n| A | 10 |\n| B | 20 |\n| C | 30 |";

  it("totals a table column and writes a calculations table", async () => {
    const skill = createDataSkill();
    const inp = inputFor("total this", table);
    const r = await skill.run(inp);
    expect(r.change?.note).toContain("## Calculations");
    expect(r.change?.note).toContain("60");
    expect(r.badge).toBe("VERIFIED");
  });

  it("adds a 10% buffer with real arithmetic", async () => {
    const skill = createDataSkill();
    const inp = inputFor("total this and add a 10% buffer", table);
    const r = await skill.run(inp);
    // total 60, buffered = 66
    expect(r.message).toContain("66");
    expect(r.badge).toBe("VERIFIED");
  });

  it("no table/numbers → honest UNVERIFIED, no change", async () => {
    const skill = createDataSkill();
    const inp = inputFor("total", "just words here");
    const r = await skill.run(inp);
    expect(r.change).toBeUndefined();
    expect(r.badge).toBe("UNVERIFIED");
  });

  it("verifier recomputes independently", async () => {
    const skill = createDataSkill();
    const inp = inputFor("total this", table);
    const r = await skill.run(inp);
    if (!skill.verifier) throw new Error("no verifier");
    const v = await skill.verifier(inp, r);
    expect(v.badge).toBe("VERIFIED");
    expect(v.badgeEvidence.join(" ")).toContain("independent");
  });

  it("labelled list: verifier confirms full-set average (Stage 7 regression)", async () => {
    const skill = createDataSkill();
    const inp = inputFor("average the numbers", "Measurements: 2, 4, 9");
    const r = await skill.run(inp);
    expect(r.change?.note).toContain("Average | 5.00");
    if (!skill.verifier) throw new Error("no verifier");
    const v = await skill.verifier(inp, r);
    expect(v.badge).toBe("VERIFIED");
  });
});
