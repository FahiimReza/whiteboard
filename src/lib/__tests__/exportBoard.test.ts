import { describe, expect, it } from "vitest";
import { fitRect, safeFilename } from "../exportBoard";

describe("export helpers (#7)", () => {
  it("fitRect centres wide content inside the page with margin", () => {
    const r = fitRect(842, 595, 2000, 1000);
    expect(r.w).toBeLessThanOrEqual(842 - 72);
    expect(r.h).toBeLessThanOrEqual(595 - 72);
    expect(r.x).toBeGreaterThanOrEqual(36);
    expect(r.y).toBeGreaterThanOrEqual(36);
    // aspect preserved
    expect(r.w / r.h).toBeCloseTo(2, 5);
  });
  it("fitRect centres tall content", () => {
    const r = fitRect(595, 842, 500, 2000);
    expect(r.w / r.h).toBeCloseTo(0.25, 5);
    expect(r.x + r.w).toBeLessThanOrEqual(595 - 36 + 1);
  });
  it("safeFilename strips path-hostile characters", () => {
    expect(safeFilename('a/b:c*?"<>|', "png")).toBe("a-b-c-.png");
    expect(safeFilename("   ", "svg")).toBe("board.svg");
    expect(safeFilename("My Board", "pdf")).toBe("My-Board.pdf");
  });
});
