/**
 * Skills agent entry point. Registers built-in skills, builds the registry +
 * router, and exports the factory used by the UI layer.
 */

import { createRegistry } from "@/lib/agent/registry";
import { createRouter } from "@/lib/agent/router";
import { createOrchestrator } from "@/lib/agent/orchestrator";
import { createMathSkill } from "@/lib/agent/skills/math";
import { createWritingSkill } from "@/lib/agent/skills/writing";
import { createDataSkill } from "@/lib/agent/skills/data";
import { createStudySkill } from "@/lib/agent/skills/study";
import { createCodeSkill } from "./skills/code";
import { createCanvasSkill } from "@/lib/agent/skills/canvas";
import { createSlidesSkill } from "@/lib/agent/skills/slides";
import { createResearchSkill } from "@/lib/agent/skills/research";
import type { Skill } from "@/lib/agent/types";

const BUILT_IN: Skill[] = [
  createMathSkill(),
  createWritingSkill(),
  createDataSkill(),
  createStudySkill(),
  createCanvasSkill(),
  createSlidesSkill(),
  createResearchSkill(),
];

export function createAgent(opts: {
  llm: (prompt: string) => Promise<string>;
  sandbox?: Parameters<typeof createCodeSkill>[0]["sandbox"];
}) {
  const code = createCodeSkill({ llm: opts.llm, sandbox: opts.sandbox });
  const builtIn = [...BUILT_IN, code];
  const registry = createRegistry(builtIn);
  const router = createRouter(registry);
  const orchestrator = createOrchestrator(registry);

  return { registry, router, orchestrator, skills: builtIn };
}

export type Agent = ReturnType<typeof createAgent>;
