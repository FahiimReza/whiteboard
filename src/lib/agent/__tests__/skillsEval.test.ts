/**
 * Skills eval runner (Stage 5; Stage 6 adds slides/research): executes
 * qa/skills_eval.json (10 cases per built-in skill) against the real skill
 * implementations with a FakeLLM (canned/sequence responses) and a
 * FakeSandbox (canned results) — no live model, no network, no Worker.
 * Expectations: exact badge, optional repairs count, no-change on hard
 * failures, and substring checks on the proposed note / message / badge
 * evidence. Results feed qa/SKILLS_EVAL.md.
 */
import { beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error node builtins used only to read the eval JSON in tests; @types/node is not installed
import { readFileSync } from "node:fs";
// @ts-expect-error node builtins used only to read the eval JSON in tests; @types/node is not installed
import { resolve } from "node:path";
import { createMathSkill } from "../skills/math";
import { createWritingSkill } from "../skills/writing";
import { createDataSkill } from "../skills/data";
import { createStudySkill } from "../skills/study";
import { createCodeSkill } from "../skills/code";
import { createCanvasSkill } from "../skills/canvas";
import { createSlidesSkill } from "../skills/slides";
import { createResearchSkill } from "../skills/research";
import type { Mode, Skill, SkillRunInput } from "../types";

type SandboxResult = { ok: boolean; output: string; timedOut: boolean; error?: string };
type EvalCase = {
  id: string;
  skill: string;
  mode?: Mode;
  message: string;
  note?: string;
  canvasText?: string;
  selection?: string | null;
  boardId?: number;
  sources?: { boardId: number; boardName: string; note: string }[];
  llmResponse?: string;
  llmSequence?: string[];
  sandbox?: SandboxResult;
  expect: {
    badge: string;
    noChange?: boolean;
    repairs?: number;
    noteContains?: string[];
    messageContains?: string[];
    evidenceContains?: string[];
    elementCountMin?: number;
    labelsContain?: string[];
  };
};

const evalPath = resolve((import.meta as unknown as { dirname: string }).dirname, "../../../../qa/skills_eval.json");
const parsed = JSON.parse(readFileSync(evalPath, "utf8")) as { cases: EvalCase[] };
const cases = parsed.cases;

const shimStore = new Map<string, string>();

beforeEach(() => {
  // localStorage shim for the study skill (node env has none).
  shimStore.clear();
  const shim = {
    getItem(k: string): string | null { return shimStore.has(k) ? (shimStore.get(k) ?? null) : null; },
    setItem(k: string, v: string): void { shimStore.set(k, v); },
    removeItem(k: string): void { shimStore.delete(k); },
  };
  globalThis.localStorage ??= shim as unknown as Storage;
});

function fakeLlm(c: EvalCase): (prompt: string) => Promise<string> {
  if (c.llmSequence && c.llmSequence.length) {
    let i = 0;
    return async () => c.llmSequence![Math.min(i++, c.llmSequence!.length - 1)];
  }
  const fixed = c.llmResponse ?? "";
  return async () => fixed;
}

function fakeSandbox(c: EvalCase) {
  return async (): Promise<SandboxResult> => {
    const s = c.sandbox ?? { ok: true, output: "", timedOut: false };
    if (s.output === "PLACEHOLDER_BIG_OUTPUT") return { ...s, output: "x".repeat(10000) };
    return s;
  };
}

function skillFor(c: EvalCase): Skill {
  switch (c.skill) {
    case "math": return createMathSkill();
    case "writing": return createWritingSkill();
    case "data": return createDataSkill();
    case "study": return createStudySkill();
    case "code": return createCodeSkill({ llm: fakeLlm(c), sandbox: fakeSandbox(c) });
    case "canvas": return createCanvasSkill();
    case "slides": return createSlidesSkill();
    case "research": return createResearchSkill();
    default: throw new Error(`unknown skill in eval case ${c.id}: ${c.skill}`);
  }
}

async function runCase(c: EvalCase) {
  const skill = skillFor(c);
  const input: SkillRunInput = {
    skill,
    mode: c.mode ?? "do",
    message: c.message,
    context: {
      note: c.note ?? "",
      canvasText: c.canvasText ?? "",
      selection: c.selection ?? null,
      boardNames: [],
      researchSources: c.sources,
    },
    boardId: c.boardId ?? 1,
    llm: fakeLlm(c),
  };
  const result = await skill.run(input);
  return skill.verifier ? await skill.verifier(input, result) : result;
}

describe("skills eval set shape", () => {
  it("has exactly 10 cases per built-in skill", () => {
    const counts = new Map<string, number>();
    for (const c of cases) counts.set(c.skill, (counts.get(c.skill) ?? 0) + 1);
    expect([...counts.keys()].sort()).toEqual(["canvas", "code", "data", "math", "research", "slides", "study", "writing"]);
    for (const [skill, n] of counts) expect(n, skill).toBe(10);
    expect(cases.length).toBe(80);
  });
});

describe("skills eval (FakeLLM)", () => {
  for (const c of cases) {
    it(`${c.skill}/${c.id}`, async () => {
      const r = await runCase(c);
      expect(r.badge, `badge evidence: ${r.badgeEvidence.join(" | ")}`).toBe(c.expect.badge);
      if (c.expect.repairs !== undefined) expect(r.repairs).toBe(c.expect.repairs);
      if (c.expect.noChange) expect(r.change).toBeUndefined();
      for (const s of c.expect.noteContains ?? []) {
        expect(r.change?.note ?? "", `note should contain ${JSON.stringify(s)}; message=${r.message}`).toContain(s);
      }
      for (const s of c.expect.messageContains ?? []) {
        expect(r.message ?? "").toContain(s);
      }
      for (const s of c.expect.evidenceContains ?? []) {
        expect(r.badgeEvidence.join(" ")).toContain(s);
      }
      if (c.expect.elementCountMin !== undefined) {
        expect((r.change?.elements ?? []).length).toBeGreaterThanOrEqual(c.expect.elementCountMin);
      }
      for (const s of c.expect.labelsContain ?? []) {
        const els = (r.change?.elements ?? []) as Array<Record<string, any>>;
        const labels = els
          .map((e) => String(e.label?.text ?? e.text ?? e.name ?? ""))
          .join("\n");
        expect(labels, `element labels should contain ${JSON.stringify(s)}; got: ${labels}`).toContain(s);
      }
    });
  }
});
