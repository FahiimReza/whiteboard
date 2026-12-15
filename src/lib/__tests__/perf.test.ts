import { describe, expect, it } from "vitest";
import { benchmarkSteps, formatHeapMB, generateStressElements } from "../perf";

describe("perf helpers (#30)", () => {
  it("generates exactly n unique live elements", () => {
    const els = generateStressElements(1000);
    expect(els).toHaveLength(1000);
    expect(new Set(els.map((e) => e.id)).size).toBe(1000);
  });
  it("benchmark completes and returns a finite non-negative ms value", () => {
    const ms = benchmarkSteps(1000, 5);
    expect(Number.isFinite(ms)).toBe(true);
    expect(ms).toBeGreaterThanOrEqual(0);
  });
  it("formats heap sizes", () => {
    expect(formatHeapMB(1024 * 1024 * 12.5)).toBe("12.5 MB");
    expect(formatHeapMB(undefined)).toContain("not exposed");
  });
});
