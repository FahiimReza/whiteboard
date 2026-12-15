/**
 * Code skill — Stage 2.2.
 *
 * Detects code blocks in notes/canvas, runs JavaScript/TypeScript snippets in
 * a sandboxed Worker (no network, no filesystem, timeout + output caps), shows
 * real output, and proposes fixes/tests/completions — run BEFORE labeling
 * VERIFIED. Other languages are UNVERIFIED unless an offline runtime exists.
 */

import type { Badge, Skill, SkillRunInput, SkillResult } from "@/lib/agent/types";

export type CodeSandbox = (code: string, language: string, timeoutMs?: number) => Promise<{
  ok: boolean;
  output: string;
  error?: string;
  timedOut: boolean;
}>;

const OUTPUT_CAP = 4000;
const DEFAULT_TIMEOUT_MS = 10_000;

function cap(s: string): string {
  if (s.length <= OUTPUT_CAP) return s;
  return s.slice(0, OUTPUT_CAP) + `\n…[output truncated at ${OUTPUT_CAP} chars]`;
}

function detectCodeBlock(text: string): { language: string; code: string } | null {
  const m = text.match(/```(\w+)\n([\s\S]*?)```/);
  if (!m) return null;
  return { language: m[1].toLowerCase(), code: m[2] };
}

export function createCodeSkill(opts: { llm?: (prompt: string) => Promise<string>; sandbox?: CodeSandbox }): Skill {
  const id = "code";
  const { llm, sandbox } = opts;

  const run = async (input: SkillRunInput): Promise<SkillResult> => {
    const { message, context, mode } = input;
    const haystack = `${context.note}\n${context.selection ?? ""}\n${message}`;
    const block = detectCodeBlock(haystack);
    if (!block) {
      return {
        change: undefined,
        message: "No fenced code block found. Add one like ```js ... ``` and I will run it.",
        badge: "UNVERIFIED",
        badgeEvidence: ["No code block detected."],
        repairs: 0,
      };
    }

    const { language, code } = block;
    const isJs = language === "js" || language === "javascript";
    const isTs = language === "ts" || language === "typescript";

    if (!isJs && !isTs) {
      return {
        change: undefined,
        message: `Language “${language}” has no offline runtime in this build — output is UNVERIFIED model judgment.`,
        badge: "UNVERIFIED",
        badgeEvidence: [`No offline runtime for “${language}”.`],
        repairs: 0,
      };
    }

    if (!sandbox) {
      return {
        change: undefined,
        message: "Code sandbox is not available in this build.",
        badge: "UNVERIFIED",
        badgeEvidence: ["Sandbox callback missing."],
        repairs: 0,
      };
    }

    const runResult = await sandbox(code, language, DEFAULT_TIMEOUT_MS);
    const output = cap(runResult.output);

    let badge: Badge;
    let evidence: string[];
    if (runResult.timedOut) {
      badge = "UNVERIFIED";
      evidence = ["Sandboxed run timed out — possible infinite loop."];
    } else if (!runResult.ok && runResult.error) {
      badge = "UNVERIFIED";
      evidence = [`Sandboxed run errored: ${runResult.error}.`];
    } else {
      badge = "VERIFIED";
      evidence = [`Sandboxed run completed with real output (${output.length} chars, capped at ${OUTPUT_CAP}).`];
    }

    let messageOut: string;
    if (mode === "check") {
      messageOut = `Code check: ran “${language}” snippet. ${evidence.join(" ")} No change applied.`;
    } else if (mode === "hint") {
      messageOut = `Hint: the snippet ${runResult.ok ? "ran cleanly" : "threw: " + runResult.error}. Fix that line first.`;
    } else if (mode === "outline") {
      messageOut = `Code review outline:\n- Run snippet in sandbox\n- Compare actual vs expected output\n- Propose fix / test / completion\n- Re-run before Accepting`;
    } else {
      messageOut = `Ran the \`${language}\` snippet in the sandbox. ${output ? `Output: ${output}` : "(no output)"} ${evidence.join(" ")}`;
    }

    let changeText = "";
    if (runResult.ok && llm) {
      // Propose a test or fix based on real output.
      try {
        const proposal = await llm(
          `I ran this JavaScript snippet in a sandbox and got this output:\n\nCODE:\n${code}\n\nOUTPUT:\n${output}\n\n` +
            `The user asked: ${message}\n\nPropose a fix, test, or completion as a replacement code block. Return only the code block.\n`,
        );
        changeText = `\n\n\`\`\`${language}\n${proposal}\n\`\`\``;
      } catch {
        changeText = "";
      }
    }

    return {
      change: changeText ? { label: "Code", note: context.note + changeText, summary: messageOut } : undefined,
      message: messageOut,
      badge,
      badgeEvidence: evidence,
      repairs: 0,
      extra: { language, code, output, ran: runResult.ok, timedOut: runResult.timedOut },
    };
  };

  const verifier = async (_input: SkillRunInput, result: SkillResult): Promise<SkillResult> => {
    const extra = (result.extra ?? {}) as { ran?: boolean; timedOut?: boolean; output?: string } | undefined;
    if (!extra) return result;
    const badge: Badge = extra.ran && !extra.timedOut ? "VERIFIED" : "UNVERIFIED";
    return {
      ...result,
      badge,
      badgeEvidence: [
        extra.timedOut ? "Sandboxed run timed out." : extra.ran ? "Sandboxed run completed with real output." : "Sandboxed run did not complete.",
        ...(result.badgeEvidence ?? []),
      ],
      repairs: result.repairs ?? 0,
    };
  };

  return {
    id,
    name: "Code",
    description: "Run JavaScript/TypeScript snippets in a sandboxed Worker with real output; propose fixes and tests. Other languages: UNVERIFIED.",
    detect: {
      keywords: ["fix", "run", "test", "debug", "snippet", "javascript", "typescript"],
      patterns: [/```\s*(js|javascript|ts|typescript)\b/],
      requiresContent: true,
    },
    systemGuidance:
      "You are the Code skill. Run snippets in the sandbox first; only label VERIFIED after a successful run. " +
      "Propose fixes/tests/completions and re-run them before claiming they work.",
    tools: ["read-note", "read-selection", "propose-change", "sandbox", "ask-user"],
    modes: ["do", "hint", "check"],
    verifier,
    examples: ["fix this function", "run the snippet", "write a test for it"],
    run,
  };
}
