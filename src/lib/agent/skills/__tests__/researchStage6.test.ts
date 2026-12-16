/**
 * Stage 6 research: citation verifier strips invented passages (badge
 * downgrades), valid citations verify VERIFIED, current-information
 * questions are refused without a model call, and retrieval finds the
 * relevant paragraph. FakeLLM only — no network.
 */
import { describe, expect, it } from "vitest";
import {
  createResearchSkill,
  retrievePassages,
  verifyCitations,
  type ResearchSource,
} from "../research";
import type { SkillRunInput } from "../../types";

const sources: ResearchSource[] = [
  {
    boardId: 1,
    boardName: "Photosynthesis",
    note: "# Photosynthesis\nChlorophyll absorbs sunlight and converts carbon dioxide into glucose.\n\nRoots anchor the plant and absorb water from the soil for transport to the leaves.",
  },
  {
    boardId: 2,
    boardName: "Geography",
    note: "The Thames flows through London past many historic bridges and wharves along its banks.",
  },
];

function inputFor(llm: (p: string) => Promise<string>, message: string, note = ""): SkillRunInput {
  const skill = createResearchSkill();
  return {
    skill,
    mode: "do",
    message,
    context: { note, canvasText: "", selection: null, boardNames: ["Photosynthesis", "Geography"], researchSources: sources },
    boardId: 1,
    llm,
  };
}

const VALID_PASSAGE = "Chlorophyll absorbs sunlight and converts carbon dioxide into glucose.";

describe("retrieval + citation verification (pure)", () => {
  it("retrievePassages ranks the matching paragraph first", () => {
    const got = retrievePassages(sources, "According to my notes, what does chlorophyll absorb?");
    expect(got.length).toBeGreaterThan(0);
    expect(got[0].boardName).toBe("Photosynthesis");
    expect(got[0].passage).toContain("Chlorophyll absorbs sunlight");
  });

  it("verifyCitations strips invented passages and unknown boards", () => {
    const { valid, stripped } = verifyCitations(
      [
        { board: "Photosynthesis", passage: VALID_PASSAGE },
        { board: "Photosynthesis", passage: "Plants emit chlorophyll rays at night." },
        { board: "Atlantis", passage: VALID_PASSAGE },
      ],
      sources,
    );
    expect(valid.length).toBe(1);
    expect(stripped).toBe(2);
  });
});

describe("research skill", () => {
  it("valid verbatim citation → VERIFIED, passage shown in answer", async () => {
    const llm = async () =>
      JSON.stringify({
        answer: "Chlorophyll absorbs sunlight for photosynthesis.",
        citations: [{ board: "Photosynthesis", passage: VALID_PASSAGE }],
        gaps: [],
      });
    const skill = createResearchSkill();
    const inp = inputFor(llm, "According to my notes, what does chlorophyll do?", sources[0].note);
    const r = await skill.run(inp);
    expect(r.badge).toBe("VERIFIED");
    expect(r.message).toContain(VALID_PASSAGE);
    expect(r.badgeEvidence.join(" ")).toContain("1/1");
  });

  it("invented citation → stripped, scrubbed from answer, UNVERIFIED", async () => {
    const invented = "Chlorophyll glows bright green in total darkness.";
    const llm = async () =>
      JSON.stringify({
        answer: `As the note says, "${invented}"`,
        citations: [{ board: "Photosynthesis", passage: invented }],
        gaps: ["Why chlorophyll glows is unexplained"],
      });
    const skill = createResearchSkill();
    const inp = inputFor(llm, "According to my notes, what does chlorophyll do?", sources[0].note);
    const r = await skill.run(inp);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.message).not.toContain(invented);
    expect(r.message).toContain("[citation removed]");
    expect(r.message).toContain("Gaps / open questions:");
    expect(r.badgeEvidence.join(" ")).toContain("Stripped 1");
  });

  it("needs-current-information → refused without calling the model", async () => {
    const llm = async () => {
      throw new Error("model must not be called");
    };
    const skill = createResearchSkill();
    const inp = inputFor(llm, "What is the latest news today?", sources[0].note);
    const r = await skill.run(inp);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.change).toBeUndefined();
    expect((r.message ?? "").toLowerCase()).toContain("current information");
  });

  it("from-your-notes with no matching passages → honest insufficient-evidence, no model call", async () => {
    const llm = async () => {
      throw new Error("model must not be called");
    };
    const skill = createResearchSkill();
    const inp = inputFor(llm, "According to my notes, how do penguins incubate eggs?", sources[0].note);
    const r = await skill.run(inp);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.change).toBeUndefined();
    expect(r.message).toContain("couldn't find passages");
  });

  it("verifier downgrades a result whose citations stop verifying", async () => {
    const skill = createResearchSkill();
    const inp = inputFor(async () => "", "According to my notes, what does chlorophyll do?", sources[0].note);
    if (!skill.verifier) throw new Error("no verifier");
    const forged = await skill.verifier(inp, {
      change: undefined,
      message: "trust me",
      badge: "VERIFIED",
      badgeEvidence: ["forged"],
      repairs: 0,
      extra: { citations: [{ board: "Photosynthesis", passage: "This sentence is nowhere in the note at all." }] },
    });
    expect(forged.badge).toBe("UNVERIFIED");
    expect(forged.badgeEvidence.join(" ")).toContain("downgraded");
  });
});
