import { beforeEach, describe, expect, it, vi } from "vitest";

const { llmComplete } = vi.hoisted(() => ({ llmComplete: vi.fn() }));
vi.mock("../aiClient", () => ({ llmComplete }));

import { clusterElements, runWithRetry, MAX_CLUSTER_ITEMS } from "../aiActions";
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
