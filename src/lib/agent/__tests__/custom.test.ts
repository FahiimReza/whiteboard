import { describe, expect, it } from "vitest";
import { parseCustomSkill, parseFrontMatter, serializeCustomSkill, slugify } from "../custom";

const SAMPLE = `---
name: Summarize for Kids
description: Explain simply
instructions: |
  You are a friendly tutor.
  Explain everything like the reader is 10.
examples:
  - explain photosynthesis
  - explain gravity
---
Extra body notes here.`;

describe("parseFrontMatter", () => {
  it("parses name/description", () => {
    const { meta } = parseFrontMatter(SAMPLE);
    expect(meta.name).toBe("Summarize for Kids");
    expect(meta.description).toBe("Explain simply");
  });

  it("parses block scalar instructions", () => {
    const { meta } = parseFrontMatter(SAMPLE);
    expect(meta.instructions).toBe("You are a friendly tutor.\nExplain everything like the reader is 10.");
  });

  it("parses list examples", () => {
    const { meta } = parseFrontMatter(SAMPLE);
    expect(meta.examples).toBe("explain photosynthesis\nexplain gravity");
  });

  it("body is the text after front-matter", () => {
    const { body } = parseFrontMatter(SAMPLE);
    expect(body).toBe("Extra body notes here.");
  });

  it("throws without front-matter", () => {
    expect(() => parseFrontMatter("just text")).toThrow(/front-matter/);
  });
});

describe("parseCustomSkill", () => {
  it("builds a CustomSkill with slug id and merged instructions", () => {
    const s = parseCustomSkill(SAMPLE);
    expect(s.id).toBe("summarize-for-kids");
    expect(s.name).toBe("Summarize for Kids");
    expect(s.instructions).toContain("friendly tutor");
    expect(s.instructions).toContain("Extra body notes here.");
    expect(s.examples).toEqual(["explain photosynthesis", "explain gravity"]);
    expect(s.enabled).toBe(true);
  });

  it("requires name and instructions", () => {
    expect(() => parseCustomSkill("---\nname: X\n---\n")).toThrow(/instructions/);
    expect(() => parseCustomSkill("---\ninstructions: hi\n---\n")).toThrow(/name/);
  });

  it("respects explicit id and enabled=false", () => {
    const md = "---\nid: custom1\nname: N\ninstructions: do x\nenabled: false\n---\n";
    const s = parseCustomSkill(md);
    expect(s.id).toBe("custom1");
    expect(s.enabled).toBe(false);
  });
});

describe("serializeCustomSkill round-trip", () => {
  it("round-trips through parse", () => {
    const s = parseCustomSkill(SAMPLE);
    const md = serializeCustomSkill(s);
    const back = parseCustomSkill(md, s.id);
    expect(back.name).toBe(s.name);
    expect(back.instructions).toContain("friendly tutor");
    expect(back.examples).toEqual(s.examples);
  });
});

describe("slugify", () => {
  it("slugifies names", () => {
    expect(slugify("My Cool Skill!!")).toBe("my-cool-skill");
    expect(slugify("!!!")).toBe("skill");
  });
});
