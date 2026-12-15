import { describe, expect, it } from "vitest";
import { countChecklists, toggleCheckbox, wikilinksToMarkdown } from "../markdown";

const DOC = "# Plan\n\n- [ ] first task\n- plain bullet\n- [x] done task\n  - [ ] nested task\n\n| A | B |\n|---|---|\n| 1 | 2 |\n";

describe("toggleCheckbox (#11)", () => {
  it("counts GFM checklist items (incl. nested)", () => {
    expect(countChecklists(DOC)).toBe(3);
  });
  it("checks/unchecks the nth occurrence only", () => {
    const checked = toggleCheckbox(DOC, 0, true);
    expect(checked).toContain("- [x] first task");
    expect(checked).toContain("- [x] done task");
    expect(checked).toContain("  - [ ] nested task");
    const unchecked = toggleCheckbox(checked, 1, false);
    expect(unchecked).toContain("- [ ] done task");
  });
  it("out-of-range occurrence leaves the document unchanged", () => {
    expect(toggleCheckbox(DOC, 99, true)).toBe(DOC);
  });
});

describe("wikilinksToMarkdown (#12 prep)", () => {
  it("rewrites [[Name]] to a #board: link, leaves other text alone", () => {
    expect(wikilinksToMarkdown("see [[Project Alpha]] and [[x]]")).toBe(
      "see [Project Alpha](#board:Project%20Alpha) and [x](#board:x)",
    );
    expect(wikilinksToMarkdown("no links [regular](http://e)")).toBe("no links [regular](http://e)");
  });
});
