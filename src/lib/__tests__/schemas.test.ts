import { describe, expect, it } from "vitest";
import {
  ClusterJsonSchema,
  ClusterSchema,
  FlowchartJsonSchema,
  FlowchartSchema,
  RewriteSchema,
  SummaryJsonSchema,
  SummarySchema,
} from "../schemas";

describe("zod schemas", () => {
  it("accepts valid payloads", () => {
    expect(SummarySchema.parse({ summary: "s", tasks: ["a"] })).toEqual({ summary: "s", tasks: ["a"] });
    expect(RewriteSchema.parse({ text: "hi" })).toEqual({ text: "hi" });
    expect(
      FlowchartSchema.parse({ nodes: [{ id: "a", label: "A", x: 1, y: 2 }], edges: [{ from: "a", to: "a" }] }).nodes).toHaveLength(1);
    expect(ClusterSchema.parse({ clusters: [{ name: "C", ids: ["1"] }] }).clusters[0].name).toBe("C");
  });

  it("rejects invalid payloads", () => {
    expect(() => SummarySchema.parse({ summary: 1, tasks: [] })).toThrow();
    expect(() => FlowchartSchema.parse({ nodes: [{ id: "a", label: "A" }], edges: [] })).toThrow();
    expect(() => ClusterSchema.parse({ clusters: [{ name: "C", ids: "nope" }] })).toThrow();
  });
});

describe("strict JSON schemas for llama.cpp", () => {
  it("are strict objects with all properties required", () => {
    for (const s of [SummaryJsonSchema, FlowchartJsonSchema, ClusterJsonSchema]) {
      expect(s.type).toBe("object");
      expect(s.additionalProperties).toBe(false);
      expect(Object.keys(s.properties)).toEqual(s.required);
    }
    const fc = FlowchartJsonSchema as unknown as { properties: { nodes: { items: { required: string[] } } } };
    expect(fc.properties.nodes.items.required).toEqual(["id", "label", "x", "y"]);
  });
});
