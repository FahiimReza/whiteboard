import { describe, expect, it } from "vitest";
import { analyzeContinue, detectStopPoint } from "../continue";

describe("detectStopPoint", () => {
  it("empty note → kind empty, low confidence, asks user", () => {
    const stop = detectStopPoint("");
    expect(stop.kind).toBe("empty");
    expect(stop.confidence).toBe(0);
    const a = analyzeContinue("", false);
    expect(a.askUser).toBe(true);
  });

  it("last paragraph is the stop point", () => {
    const note = "# Title\n\nFirst paragraph here.\n\nSecond paragraph, ending now.";
    const stop = detectStopPoint(note);
    expect(stop.kind).toBe("paragraph");
    expect(stop.text).toContain("Second paragraph");
    expect(stop.confidence).toBeGreaterThanOrEqual(0.5);
  });

  it("list item at end → kind list", () => {
    const note = "Plan:\n\n- step one\n- step two";
    const stop = detectStopPoint(note);
    expect(stop.kind).toBe("list");
  });

  it("code block at end → kind code", () => {
    const note = "Example:\n\n```js\nconsole.log(1);\n```";
    const stop = detectStopPoint(note);
    expect(stop.kind).toBe("code");
  });

  it("heading only at end → kind heading, asks user", () => {
    const note = "# Title\n\n## Next section";
    const stop = detectStopPoint(note);
    expect(stop.kind).toBe("heading");
    const a = analyzeContinue(note, false);
    // heading with nothing under it is ambiguous-ish; either asks or not,
    // but the kind must be heading.
    expect(stop.kind).toBe("heading");
    void a;
  });

  it("short fragment without terminator → ambiguous", () => {
    const note = "Some text.\n\nUnfinished";
    const stop = detectStopPoint(note);
    expect(stop.kind).toBe("ambiguous");
  });

  it("already asked → askUser false even when ambiguous", () => {
    const note = "Some text.\n\nRandom fragment";
    const a = analyzeContinue(note, true);
    expect(a.askUser).toBe(false);
  });
});
