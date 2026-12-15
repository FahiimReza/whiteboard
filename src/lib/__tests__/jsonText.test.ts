import { describe, expect, it } from "vitest";
import { extractJsonObject, looksLikeCanvasOpsJson, stripReasoning, unwrapTextEnvelope } from "../jsonText";

describe("stripReasoning", () => {
  it("removes closed think blocks", () => {
    expect(stripReasoning("<think>secret plan</think>{\"a\":1}")).toBe("{\"a\":1}");
    expect(stripReasoning("before<think>middle</think>after")).toBe("beforeafter");
  });

  it("removes an unclosed trailing think block", () => {
    expect(stripReasoning("answer<think>still thinking")).toBe("answer");
  });

  it("leaves plain text untouched", () => {
    expect(stripReasoning("hello <world>")).toBe("hello <world>");
  });
});

describe("extractJsonObject", () => {
  it("extracts JSON from fenced, think-wrapped prose", () => {
    const raw = "<think>plan</think>Here you go:\n```json\n{\"skills\":[\"canvas\"]}\n```";
    expect(extractJsonObject(raw)).toBe("{\"skills\":[\"canvas\"]}");
  });
});

describe("unwrapTextEnvelope", () => {
  it("unwraps {text} envelopes", () => {
    expect(unwrapTextEnvelope("{\"text\":\"rewritten note\"}")).toBe("rewritten note");
  });

  it("passes plain text through, stripped of reasoning", () => {
    expect(unwrapTextEnvelope("<think>x</think>plain reply")).toBe("plain reply");
  });
});

describe("looksLikeCanvasOpsJson", () => {
  it("detects canvas ops objects", () => {
    expect(looksLikeCanvasOpsJson("{\"layout\":\"flowchart\",\"items\":[]}")).toBe(true);
    expect(looksLikeCanvasOpsJson("{\"text\":\"hi\"}")).toBe(false);
    expect(looksLikeCanvasOpsJson("just prose")).toBe(false);
  });
});
