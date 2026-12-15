import { beforeEach, describe, expect, it, vi } from "vitest";

const { llmComplete } = vi.hoisted(() => ({ llmComplete: vi.fn() }));
vi.mock("../aiClient", () => ({ llmComplete }));

import { clusterElements, runWithRetry, rewriteNote, isNearIdentical, textSimilarity, MAX_CLUSTER_ITEMS } from "../aiActions";
import { SummarySchema } from "../schemas";
import { z } from "zod";

beforeEach(() => {
  llmComplete.mockReset();
});

describe("runWithRetry", () => {
  it("returns parsed output on first success", async () => {
    llmComplete.mockResolvedValueOnce(JSON.stringify({ summary: "ok", tasks: [] }));
    await expect(runWithRetry("p", {}, SummarySchema)).resolves.toEqual({ summary: "ok", tasks: [] });
    expect(llmComplete).toHaveBeenCalledTimes(1);
  });

  it("retries after a validation failure, mentioning the error", async () => {
    llmComplete
      .mockResolvedValueOnce(JSON.stringify({ wrong: true }))
      .mockResolvedValueOnce(JSON.stringify({ summary: "fixed", tasks: ["t"] }));
    await expect(runWithRetry("p", {}, SummarySchema)).resolves.toEqual({ summary: "fixed", tasks: ["t"] });
    expect(llmComplete).toHaveBeenCalledTimes(2);
    expect(String(llmComplete.mock.calls[1][0])).toContain("failed validation");
  });

  it("throws after exhausting retries", async () => {
    llmComplete.mockImplementation(async () => {
      throw new Error("boom");
    });
    let caught: unknown;
    try {
      await runWithRetry("p", {}, SummarySchema, 1);
    } catch (e) {
      caught = e;
    }
    expect(String(caught)).toContain("boom");
    expect(llmComplete).toHaveBeenCalledTimes(2);
  });

  it("works with a plain zod schema", async () => {
    llmComplete.mockResolvedValueOnce(JSON.stringify({ n: 3 }));
    await expect(runWithRetry("p", {}, z.object({ n: z.number() }))).resolves.toEqual({ n: 3 });
  });
});

describe("clusterElements", () => {
  it("caps items sent to the model at MAX_CLUSTER_ITEMS", async () => {
    llmComplete.mockResolvedValue(JSON.stringify({ clusters: [] }));
    const items = Array.from({ length: MAX_CLUSTER_ITEMS + 25 }, (_, i) => ({ id: `id${i}`, text: `t${i}` }));
    await clusterElements(items);
    const prompt = String(llmComplete.mock.calls[0][0]);
    expect(prompt.split("id=").length - 1).toBe(MAX_CLUSTER_ITEMS);
    expect(prompt).toContain("additional items were omitted");
  });

  it("triggers retry without cap when under the limit", async () => {
    llmComplete.mockResolvedValue(JSON.stringify({ clusters: [{ name: "A", ids: ["x"] }] }));
    await expect(clusterElements([{ id: "x", text: "hello" }])).resolves.toEqual({ clusters: [{ name: "A", ids: ["x"] }] });
    expect(String(llmComplete.mock.calls[0][0])).not.toContain("omitted");
  });
});

describe("similarity / near-identical detection", () => {
  it("identical after normalisation is near-identical", () => {
    expect(isNearIdentical("Hello   world\nagain", "hello world again")).toBe(true);
  });

  it("word reorder with same length is near-identical", () => {
    expect(isNearIdentical("the quick brown fox jumps over", "the brown quick fox over jumps")).toBe(true);
  });

  it("expanded rewrite is not near-identical", () => {
    const orig = "Meeting notes. Fix the login bug before Friday deploy.";
    const expanded =
      "# Meeting Notes\n\nStatus: blocked.\n\n- Fix the login bug\n- Notify customers\n- Prepare rollback plan with Anna";
    expect(textSimilarity(orig, expanded)).toBeLessThan(0.92);
    expect(isNearIdentical(orig, expanded)).toBe(false);
  });

  it("similarity is 1 for same word set, 0 for disjoint", () => {
    expect(textSimilarity("a b c", "c b a")).toBe(1);
    expect(textSimilarity("alpha beta", "gamma delta")).toBe(0);
  });
});

describe("rewriteNote near-identical retry", () => {
  const input = "Fix the login bug before Friday. Notify customers about the deploy.";
  const asJson = (text: string) => JSON.stringify({ text });

  it("accepts a genuinely changed first rewrite without retrying", async () => {
    llmComplete.mockResolvedValueOnce(asJson("# Plan\n\n- Fix login bug\n- Notify customers ahead of Friday deploy"));
    const out = await rewriteNote(input);
    expect(out.text).toContain("# Plan");
    expect(llmComplete).toHaveBeenCalledTimes(1);
  });

  it("retries once with stronger prompt + temperature 0.9 when echoed", async () => {
    llmComplete
      .mockResolvedValueOnce(asJson(input))
      .mockResolvedValueOnce(asJson("# Plan\n\nTotally restructured with headings and expanded detail here."));
    const out = await rewriteNote(input);
    expect(out.text).toContain("Totally restructured");
    expect(llmComplete).toHaveBeenCalledTimes(2);
    expect(String(llmComplete.mock.calls[1][0])).toContain("almost identical");
    expect(llmComplete.mock.calls[1][3]).toEqual({ temperature: 0.9 });
  });

  it("throws a clear error when both attempts echo the input", async () => {
    llmComplete.mockResolvedValue(asJson(input));
    await expect(rewriteNote(input)).rejects.toThrow(/almost unchanged/);
    expect(llmComplete).toHaveBeenCalledTimes(2);
  });
});
