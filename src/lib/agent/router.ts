/**
 * Router: given the user's message + board context, picks one or more skills
 * (or "general") using a JSON-schema-constrained LLM call, with a keyword
 * heuristic fallback. The model output is validated with Zod; on any failure
 * the heuristic decides, flagged as `fallback: true`.
 */

import { z } from "zod";
import { llmComplete } from "@/lib/aiClient";
import type { Mode, Router, RouteDecision, SkillContext, SkillRegistry } from "./types";

const RouteSchema = z.object({
  skills: z.array(z.string()).min(1).max(5),
  reason: z.string().min(1),
  mode: z.enum(["do", "hint", "check", "explain", "practice", "outline"]).optional(),
});

const RouteJsonSchema = {
  type: "object",
  properties: {
    skills: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 5 },
    reason: { type: "string" },
    mode: { type: "string" },
  },
  required: ["skills", "reason"],
  additionalProperties: false,
};

function escapePrompt(s: string): string {
  return s.replace(/[`$]/g, "\\$&");
}

function keywordFallback(
  message: string,
  context: SkillContext,
  registry: SkillRegistry,
  enabledIds: string[],
): RouteDecision {
  const m = message.toLowerCase();
  const haystack = `${m} ${context.note.toLowerCase()} ${context.canvasText.toLowerCase()}`;

  const score = (id: string): number => {
    const s = registry.get(id);
    if (!s || !("detect" in s)) return 0;
    let n = 0;
    for (const kw of s.detect.keywords ?? []) {
      if (haystack.includes(kw.toLowerCase())) n += 1;
    }
    for (const pat of s.detect.patterns ?? []) {
      if (pat.test(message)) n += 2;
    }
    return n;
  };

  const ranked = enabledIds
    .map((id) => ({ id, score: score(id) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  const skills = ranked.slice(0, 3).map((x) => x.id);
  if (!skills.length) skills.push("general");

  let mode: Mode | undefined;
  const modeKw: Record<string, Mode> = {
    explain: "explain",
    "how does": "explain",
    "why": "explain",
    check: "check",
    "check my": "check",
    verify: "check",
    hint: "hint",
    "just a": "hint",
    quiz: "practice",
    "flashcard": "practice",
    outline: "outline",
    structure: "outline",
  };
  for (const [kw, md] of Object.entries(modeKw)) {
    if (m.includes(kw)) { mode = md; break; }
  }

  return {
    skills,
    reason: `Heuristic fallback (model routing unavailable): matched ${ranked.length} skill(s) by keyword.`,
    mode,
    fallback: true,
  };
}

export function createRouter(registry: SkillRegistry): Router {
  return {
    async route(message: string, context: SkillContext, enabledIds: string[]): Promise<RouteDecision> {
      const ids = enabledIds.filter((id) => registry.get(id));
      if (!ids.length) {
        return { skills: ["general"], reason: "No skills enabled.", mode: "do", fallback: true };
      }
      const idList = ids.map((id) => {
        const s = registry.get(id)!;
        return `- ${id}: ${s.description}`;
      }).join("\n");
      const modeList = ["do it for me", "hint only", "check my work", "explain this", "practice / quiz me", "outline only"].join(", ");
      const prompt =
        `You are a routing assistant for a local, offline-first notes app. ` +
        `Pick one or more skills (by id) that best handle the user's message, given their board context. ` +
        `Available skills:\n${idList}\n` +
        `If none apply, return skills: ["general"]. ` +
        `Suggest a mode among: ${modeList}. ` +
        `Return STRICT JSON only, no markdown fences, no extra text:\n` +
        `{ "skills": ["..."], "reason": "...", "mode": "..." }\n\n` +
        `User message: ${escapePrompt(message)}\n` +
        `Note: ${escapePrompt(context.note)}\n` +
        `Canvas text: ${escapePrompt(context.canvasText)}\n` +
        `Selection: ${escapePrompt(context.selection ?? "")}\n` +
        `Boards: ${escapePrompt(context.boardNames.join(", "))}\n`;

      try {
        const raw = await llmComplete(prompt, RouteJsonSchema, undefined, { temperature: 0.1 });
        const parsed = RouteSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) throw new Error(parsed.error.message);
        const skills = parsed.data.skills.filter((id) => ids.includes(id) || id === "general");
        if (!skills.length) skills.push("general");
        return { skills, reason: parsed.data.reason, mode: parsed.data.mode ?? undefined, fallback: false };
      } catch {
        return keywordFallback(message, context, registry, enabledIds);
      }
    },
  };
}
