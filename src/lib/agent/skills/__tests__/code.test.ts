import { describe, expect, it } from "vitest";
import { createCodeSkill } from "../code";
import type { SkillRunInput } from "../../types";

const JS_SNIPPET = "```js\nfunction add(a,b){return a-b;}\nconsole.log(add(2,3));\n```";

function inputFor(note: string, message = "fix it"): SkillRunInput {
  const skill = createCodeSkill({ sandbox: async () => ({ ok: true, output: "1", timedOut: false }) });
  return {
    skill, mode: "do", message,
    context: { note, canvasText: "", selection: null, boardNames: [] },
  };
}

describe("code skill", () => {
  it("runs JS in sandbox and shows real output → VERIFIED", async () => {
    const skill = createCodeSkill({
      llm: async () => "function add(a,b){return a+b;}",
      sandbox: async () => ({ ok: true, output: "1", timedOut: false }),
    });
    const inp: SkillRunInput = {
      skill, mode: "do", message: "fix it",
      context: { note: JS_SNIPPET, canvasText: "", selection: null, boardNames: [] },
      llm: async () => "fixed",
    };
    const r = await skill.run(inp);
    expect(r.badge).toBe("VERIFIED");
    expect(r.message).toContain("1");
  });

  it("sandbox timeout → UNVERIFIED (infinite loop guard)", async () => {
    const skill = createCodeSkill({
      sandbox: async () => ({ ok: false, output: "", timedOut: true, error: "Execution timed out." }),
    });
    const inp: SkillRunInput = {
      skill, mode: "do", message: "fix it",
      context: { note: JS_SNIPPET, canvasText: "", selection: null, boardNames: [] },
    };
    const r = await skill.run(inp);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.badgeEvidence.join(" ")).toContain("timed out");
  });

  it("sandbox error → UNVERIFIED", async () => {
    const skill = createCodeSkill({
      sandbox: async () => ({ ok: false, output: "", timedOut: false, error: "ReferenceError: x is not defined" }),
    });
    const inp = inputFor(JS_SNIPPET);
    // inputFor uses its own skill; build explicitly
    const inp2: SkillRunInput = {
      ...inp, skill,
      context: { note: JS_SNIPPET, canvasText: "", selection: null, boardNames: [] },
    };
    const r = await skill.run(inp2);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.badgeEvidence.join(" ")).toContain("errored");
  });

  it("non-JS language → UNVERIFIED offline warning", async () => {
    const skill = createCodeSkill({ sandbox: async () => ({ ok: true, output: "", timedOut: false }) });
    const inp: SkillRunInput = {
      skill, mode: "do", message: "fix it",
      context: { note: "```python\nprint(1)\n```", canvasText: "", selection: null, boardNames: [] },
    };
    const r = await skill.run(inp);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.message).toContain("python");
  });

  it("no code block → honest message, no crash", async () => {
    const skill = createCodeSkill({ sandbox: async () => ({ ok: true, output: "", timedOut: false }) });
    const inp: SkillRunInput = {
      skill, mode: "do", message: "fix it",
      context: { note: "no code here", canvasText: "", selection: null, boardNames: [] },
    };
    const r = await skill.run(inp);
    expect(r.badge).toBe("UNVERIFIED");
    expect(r.change).toBeUndefined();
  });

  it("huge output is capped (4000 chars)", async () => {
    const big = "x".repeat(10000);
    const skill = createCodeSkill({
      llm: async () => "fixed",
      sandbox: async () => ({ ok: true, output: big, timedOut: false }),
    });
    const inp: SkillRunInput = {
      skill, mode: "do", message: "fix it",
      context: { note: JS_SNIPPET, canvasText: "", selection: null, boardNames: [] },
      llm: async () => "fixed",
    };
    const r = await skill.run(inp);
    expect((r.message ?? "").length).toBeLessThan(5000 + 500);
    expect(r.message).toContain("truncated");
  });

  it("verifier upgrades only on clean sandbox run", async () => {
    const skill = createCodeSkill({ sandbox: async () => ({ ok: true, output: "ok", timedOut: false }) });
    const inp = inputFor(JS_SNIPPET);
    const r = await skill.run({ ...inp, skill });
    if (!skill.verifier) throw new Error("no verifier");
    const v = await skill.verifier(inp, r);
    expect(v.badge).toBe("VERIFIED");
  });
});
