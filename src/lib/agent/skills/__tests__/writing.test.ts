import { describe, expect, it } from "vitest";
import { createWritingSkill } from "../writing";
import type { SkillRunInput } from "../../types";

function inputFor(llm: (p: string) => Promise<string>, note: string, message = "tighten this"): SkillRunInput {
  const skill = createWritingSkill();
  return {
    skill,
    mode: "do",
    message,
    context: { note, canvasText: "", selection: null, boardNames: [] },
    llm,
  };
}

describe("writing skill", () => {
  it("produces a VERIFIED rewrite when fact quotes are preserved", async () => {
    const note = "The login service had an error. We fixed `auth.ts` before Friday.";
    const llm = async () => "We fixed `auth.ts` before Friday to resolve the login service error.";
    const skill = createWritingSkill();
    const inp = inputFor(llm, note);
    const r = await skill.run(inp);
    if (skill.verifier) {
      const v = await skill.verifier(inp, r);
      expect(v.badge).toBe("VERIFIED");
      expect(v.change?.note).toBeDefined();
    } else {
      expect(r.badge).toBe("VERIFIED");
    }
  });

  it("detects echo/no-op and retries once, then errors via echo guard", async () => {
    const note = "Fix the login bug before Friday. Notify customers about the deploy.";
    let calls = 0;
    const llm = async () => {
      calls += 1;
      return note; // echoes
    };
    const skill = createWritingSkill();
    const inp = inputFor(llm, note);
    const r = await skill.run(inp);
    expect(calls).toBe(2); // first + retry
    expect(r.repairs).toBe(1);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.change).toBeUndefined();
  });

  it("fails when output invents a quote not in source", async () => {
    const note = "The meeting moved to Tuesday.";
    const llm = async () => 'The meeting moved to Tuesday. As `secret_note.md` confirms.';
    const skill = createWritingSkill();
    const inp = inputFor(llm, note);
    const r = await skill.run(inp);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.badgeEvidence.join(" ")).toContain("not found");
  });

  it("empty note → honest message, no change", async () => {
    const skill = createWritingSkill();
    const inp = inputFor(async () => "x", "");
    const r = await skill.run(inp);
    expect(r.change).toBeUndefined();
    expect(r.badge).toBe("UNVERIFIED");
  });
});
