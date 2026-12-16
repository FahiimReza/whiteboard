/**
 * Skills framework (#Stage 1).
 *
 * A Skill is a pluggable capability the local AI can apply to a board's
 * note / canvas / selection. Every skill is:
 *  - offline-first (no network, no code execution unless it is the sandboxed
 *    code skill running in a locked-down Worker),
 *  - propose-only: a skill computes a `ProposedChange`; nothing is applied
 *    until the user Accepts the preview, atomically as one undoable step,
 *  - badge-labelled: VERIFIED (tool confirmed) / UNVERIFIED (model judgment)
 *    / FAILED-AND-REPAIRED.
 *
 * Pure logic lives here so every module is unit-testable with a FakeLLM.
 */

import type { ProposedChange } from "@/lib/aiChange";

/* ------------------------------------------------------------------ */
/* Modes                                                              */
/* ------------------------------------------------------------------ */

export type Mode = "do" | "hint" | "check" | "explain" | "practice" | "outline";

export const ALL_MODES: Mode[] = ["do", "hint", "check", "explain", "practice", "outline"];

export function modeLabel(m: Mode): string {
  switch (m) {
    case "do":
      return "Do it for me";
    case "hint":
      return "Hint only";
    case "check":
      return "Check my work";
    case "explain":
      return "Explain this";
    case "practice":
      return "Practice / quiz me";
    case "outline":
      return "Outline only";
  }
}

export function modeDescription(m: Mode): string {
  switch (m) {
    case "do":
      return "The skill makes the change for you (shown in a preview first).";
    case "hint":
      return "The skill points at what to change next, without rewriting it.";
    case "check":
      return "The skill reviews your work and reports issues, no changes applied.";
    case "explain":
      return "The skill explains how the selected part works, step by step.";
    case "practice":
      return "The skill turns the material into questions or flashcards.";
    case "outline":
      return "The skill returns a structure/outline only, no prose.";
  }
}

/* ------------------------------------------------------------------ */
/* Badges                                                             */
/* ------------------------------------------------------------------ */

export type Badge = "VERIFIED" | "UNVERIFIED" | "FAILED-AND-REPAIRED";

export function badgeLabel(b: Badge): string {
  switch (b) {
    case "VERIFIED":
      return "VERIFIED";
    case "UNVERIFIED":
      return "UNVERIFIED";
    case "FAILED-AND-REPAIRED":
      return "FAILED-AND-REPAIRED";
  }
}

export function badgeColor(b: Badge): string {
  switch (b) {
    case "VERIFIED":
      return "text-green-700 dark:text-green-400";
    case "UNVERIFIED":
      return "text-amber-700 dark:text-amber-400";
    case "FAILED-AND-REPAIRED":
      return "text-red-700 dark:text-red-400";
  }
}

export function badgeReason(b: Badge): string {
  switch (b) {
    case "VERIFIED":
      return "Confirmed by an offline tool (arithmetic / CAS / sandbox / quote-exists check).";
    case "UNVERIFIED":
      return "Model judgment only — not independently confirmed; double-check it.";
    case "FAILED-AND-REPAIRED":
      return "First attempt failed validation and was repaired by a retry.";
  }
}

/* ------------------------------------------------------------------ */
/* Skill contract                                                     */
/* ------------------------------------------------------------------ */

/** Hints the router uses to guess which skills fit a message. */
export type SkillDetect = {
  /** Keywords whose presence raises this skill's score. */
  keywords?: string[];
  /** Regexes (anchored-free) matched against the user message. */
  patterns?: RegExp[];
  /** When true the skill only applies when there is note/canvas content. */
  requiresContent?: boolean;
};

/** Read/propose tools a skill may declare. Custom skills may only use the
 * read/propose subset — never code execution or network. */
export type SkillTool =
  | { kind: "read-note" }
  | { kind: "read-canvas" }
  | { kind: "read-selection" }
  | { kind: "read-boards" }
  | { kind: "propose-change" }
  | { kind: "compute" }
  | { kind: "sandbox" }
  | { kind: "ask-user" };

export type SkillToolKind = SkillTool["kind"];

export const READ_PROPOSE_TOOLS: SkillToolKind[] = [
  "read-note",
  "read-canvas",
  "read-selection",
  "read-boards",
  "propose-change",
  "ask-user",
];

export type OutputFormatter = {
  id: string;
  label: string;
  /** Turn a raw skill result into display HTML/text for the preview. */
  render: (result: unknown) => string;
};

export type SkillContext = {
  /** Current board note (untrusted data). */
  note: string;
  /** Canvas text elements (untrusted data). */
  canvasText: string;
  /** Currently selected text (if any). */
  selection: string | null;
  /** Names of all boards (for wikilink / cross-board context). */
  boardNames: string[];
  /** Compact scene-graph summary for diagram continuation (Stage 4; canvas skill only). */
  sceneSummary?: string;
  /** Handwriting transcriptions on this board (Stage 5 math gate; math skill only).
   *  `confirmed` = user-corrected, or read with high confidence and no LaTeX ambiguity. */
  inkSteps?: { text: string; confirmed: boolean }[];
  /** DB-backed study cards/topics for this board (Stage 6; study skill only).
   *  Absent in unit tests → the skill falls back to legacy localStorage state. */
  studyCards?: StudyCardData[];
  studyTopics?: StudyTopicData[];
  /** Epoch-seconds clock override for study scheduling (tests). */
  studyNowTs?: number;
  saveStudyCards?: (cards: StudyCardData[]) => Promise<void>;
  saveStudyTopics?: (topics: StudyTopicData[]) => Promise<void>;
  recordStudyMiss?: (topic: string) => Promise<void>;
  /** All boards' note texts for offline research synthesis (Stage 6; research skill only). */
  researchSources?: { boardId: number; boardName: string; note: string }[];
};

/** One spaced-repetition card as the study skill moves it around (Stage 6). */
export type StudyCardData = {
  front: string;
  back: string;
  citation: string;
  topic: string;
  due_at: number;
  interval_d: number;
  ease: number;
  reps: number;
};

export type StudyTopicData = { topic: string; misses: number };

export type SkillResult = {
  /** The proposed change (may be empty for check/explain/practice modes). */
  change?: ProposedChange;
  /** Human-readable text to show alongside/instead of the preview. */
  message?: string;
  /** Badge earned by this run. */
  badge: Badge;
  /** Why this badge (quoted evidence where VERIFIED). */
  badgeEvidence: string[];
  /** Repair attempts made (0 = first try passed). */
  repairs: number;
  /** Data the UI may render specially (e.g. quiz questions, chart shapes). */
  extra?: Record<string, unknown>;
};

export type SkillRunInput = {
  skill: Skill;
  mode: Mode;
  message: string;          // user's request ("solve the rest", "tighten this", …)
  context: SkillContext;
  boardId?: number;         // active board, for per-board state (study weak topics, …)
  /** Model callback provided by the caller (FakeLLM in tests, llmComplete in the app). */
  llm?: (prompt: string) => Promise<string>;
  /** Schema-constrained model callback (strict JSON schema server-side). Skills
   * that emit structured JSON should prefer this when present. */
  llmStructured?: (prompt: string, schema: unknown, imageDataUrl?: string) => Promise<string>;
  /** Optional canvas screenshot (data URL) for vision-capable runs. */
  imageDataUrl?: string | null;
  /** Image-aware model callback; canvas skill prefers it when an image is attached. */
  llmImage?: (prompt: string, imageDataUrl: string) => Promise<string>;
  signal?: AbortSignal;
};

/** What the model (or heuristic fallback) returns from the router. */
export type RouteDecision = {
  /** Skill ids to try, in preference order; "general" means no skill. */
  skills: string[];
  /** Why this routing was chosen. */
  reason: string;
  /** Suggested mode (may be overridden by the user). */
  mode?: Mode;
  /** Was this a heuristic fallback because the model was unavailable/invalid? */
  fallback: boolean;
};

/** Question classification (#Stage 3). */
export type QuestionClass =
  | "from-your-notes"
  | "computable"
  | "general-knowledge"
  | "needs-current-information";

export type Classification = {
  cls: QuestionClass;
  caveat: string;
  howToVerify: string;
};

/** Custom skill persisted in localStorage (+ backup/export). */
export type CustomSkill = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  examples: string[];
  createdAt: string;
  updatedAt: string;
  enabled: boolean;
};

/** Minimal skill contract: built-in skills implement this without the model;
 * the model only proposes content inside the skill's guardrails. */
export type Skill = {
  id: string;
  name: string;
  description: string;
  detect: SkillDetect;
  /** System guidance injected into the model prompt when this skill is active. */
  systemGuidance: string;
  /** Tool kinds this skill may use (custom skills: read/propose only). */
  tools: SkillToolKind[];
  modes: Mode[];
  /** Optional deterministic verifier: runs after the model proposes, can
   * upgrade/downgrade the badge and/or repair the result. */
  verifier?: (input: SkillRunInput, result: SkillResult) => SkillResult | Promise<SkillResult>;
  outputFormatters?: OutputFormatter[];
  examples?: string[];
  /** Run the skill: produce a SkillResult (change + badge). Never applies. */
  run: (input: SkillRunInput) => SkillResult | Promise<SkillResult>;
};

export type SkillRegistry = {
  builtIn: Map<string, Skill>;
  custom: Map<string, CustomSkill>;
  get(id: string): Skill | CustomSkill | undefined;
  all(): (Skill | CustomSkill)[];
  enabled(): (Skill | CustomSkill)[];
  addCustom(s: CustomSkill): void;
  updateCustom(id: string, patch: Partial<CustomSkill>): void;
  removeCustom(id: string): void;
  /** Convert a custom skill into a Skill (prompt-based, UNVERIFIED). */
  asSkill(c: CustomSkill): Skill;
};

export type Router = {
  route(message: string, context: SkillContext, enabledIds: string[]): Promise<RouteDecision>;
};

export type SkillOrchestrator = {
  run(input: SkillRunInput): Promise<{ result: SkillResult; decision: RouteDecision }>;
};
