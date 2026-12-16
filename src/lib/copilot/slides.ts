/**
 * Slide decks (AI Co-Pilot v2 Stage 6): a strict DeckSpec (model emits
 * JSON) → deterministic 1280×720 frames in a row. Frame order = x order,
 * which is exactly how PresentationMode steps through frames, and PDF
 * export needs no changes. Content elements are registered as frame
 * children so Present frames the whole slide.
 *
 * Pure builders (formula rendering injected for tests). The skill
 * (`agent/skills/slides.ts`) owns prompting/parsing; this module owns
 * spec validation, layout, and the append-only note appendix.
 */

import { z } from "zod";
import { frameSkeleton, nextUid, type AnyEl } from "@/lib/canvasElements";
import { formulaElements, type FormulaRenderer } from "@/lib/copilot/diagram/formula";

export const SLIDE_W = 1280;
export const SLIDE_H = 720;
export const SLIDE_GAP = 60;

export const SlideSpecSchema = z.object({
  heading: z.string().trim().min(1).max(120),
  bullets: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
  /** LaTeX rendered through the Stage 4 formula pipeline. */
  formula: z.string().trim().max(300).optional(),
  /** Reserved prompt for a diagram; rendered as a caption (see skill). */
  diagram: z.string().trim().max(300).optional(),
  /** Reserved prompt for a plot; rendered as a caption (see skill). */
  plot: z.string().trim().max(300).optional(),
  speakerNote: z.string().trim().max(2000).optional(),
});
export type SlideSpec = z.infer<typeof SlideSpecSchema>;

export const QuizItemSchema = z.object({
  question: z.string().trim().min(1).max(300),
  answer: z.string().trim().min(1).max(500),
});
export type QuizItem = z.infer<typeof QuizItemSchema>;

export const DeckSpecSchema = z.object({
  title: z.string().trim().min(1).max(160),
  slides: z.array(SlideSpecSchema).min(1).max(12),
  quiz: z.array(QuizItemSchema).max(10).optional(),
});
export type DeckSpec = z.infer<typeof DeckSpecSchema>;

/** Hand-written strict JSON schema for server-side grammar (same shape the
 *  router/canvas skills use; avoids prefixItems/$defs llama.cpp rejects). */
export const DECK_JSON_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    slides: {
      type: "array",
      minItems: 1,
      maxItems: 12,
      items: {
        type: "object",
        properties: {
          heading: { type: "string" },
          bullets: { type: "array", items: { type: "string" }, maxItems: 8 },
          formula: { type: "string" },
          diagram: { type: "string" },
          plot: { type: "string" },
          speakerNote: { type: "string" },
        },
        required: ["heading", "bullets"],
        additionalProperties: false,
      },
    },
    quiz: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        properties: {
          question: { type: "string" },
          answer: { type: "string" },
        },
        required: ["question", "answer"],
        additionalProperties: false,
      },
    },
  },
  required: ["title", "slides"],
  additionalProperties: false,
} as const;

export type DeckBuildResult = {
  elements: AnyEl[];
  files: Record<string, unknown>;
  frameIds: string[];
};

/** Deterministic length follow-ups ("shorter deck" / "longer deck"). */
export function clampDeck(spec: DeckSpec, mode: "shorter" | "longer" | "normal"): DeckSpec {
  if (mode === "normal") return spec;
  if (mode === "shorter") {
    return {
      ...spec,
      slides: spec.slides.slice(0, 4).map((s) => ({ ...s, bullets: s.bullets.slice(0, 4) })),
      quiz: spec.quiz?.slice(0, 3),
    };
  }
  return {
    ...spec,
    slides: spec.slides.map((s) => ({ ...s, bullets: s.bullets.slice(0, 8) })),
  };
}

function clampFormulaWidth(el: AnyEl, maxW: number): AnyEl {
  const w = typeof el.width === "number" ? el.width : 0;
  if (w > maxW && w > 0) {
    const scale = maxW / w;
    return { ...el, width: Math.round(maxW), height: Math.round((el.height ?? 0) * scale) };
  }
  return el;
}

/**
 * Build the deck's skeletons: one 1280×720 frame per slide in a row
 * (same y, ascending x — PresentationMode order), heading + bullets as
 * text children, optional formula image, diagram/plot as captions.
 * A quiz (when present) becomes a final questions-only slide; answers
 * never enter elements (see speakerNotesAppendix).
 */
export async function buildDeckElements(
  spec: DeckSpec,
  opts: { origin?: { x: number; y: number }; prefix?: string; render?: FormulaRenderer } = {},
): Promise<DeckBuildResult> {
  const prefix = opts.prefix ?? `deck-${nextUid()}`;
  const ox = opts.origin?.x ?? 0;
  const oy = opts.origin?.y ?? 0;
  const slides: SlideSpec[] = [
    ...spec.slides,
    ...(spec.quiz && spec.quiz.length
      ? [{ heading: "Quiz", bullets: spec.quiz.map((q) => q.question) }]
      : []),
  ];
  const elements: AnyEl[] = [];
  const files: Record<string, unknown> = {};
  const frameIds: string[] = [];

  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i];
    const fx = ox + i * (SLIDE_W + SLIDE_GAP);
    const fy = oy;
    const frameId = `${prefix}-frame-${i}`;
    const frame = frameSkeleton(fx, fy, SLIDE_W, SLIDE_H, slide.heading, frameId);
    const childIds: string[] = [];
    const children: AnyEl[] = [];

    children.push({
      type: "text",
      id: `${prefix}-h-${i}`,
      x: fx + 56,
      y: fy + 44,
      text: slide.heading,
      fontSize: 40,
    });
    childIds.push(`${prefix}-h-${i}`);

    let cursorY = fy + 140;
    if (slide.bullets.length) {
      children.push({
        type: "text",
        id: `${prefix}-b-${i}`,
        x: fx + 56,
        y: cursorY,
        text: slide.bullets.map((b) => `• ${b}`).join("\n"),
        fontSize: 26,
      });
      childIds.push(`${prefix}-b-${i}`);
      cursorY += slide.bullets.length * 44 + 24;
    }

    if (slide.formula) {
      const rendered = await formulaElements([slide.formula], {
        origin: { x: fx + 56, y: cursorY },
        prefix: `${prefix}-fx-${i}`,
        render: opts.render,
      });
      for (const [fileId, data] of Object.entries(rendered.files)) files[fileId] = data;
      for (const el of rendered.elements) {
        const clamped = clampFormulaWidth(el, SLIDE_W - 112);
        children.push(clamped);
        childIds.push(String(clamped.id));
      }
    }

    const captions: string[] = [];
    if (slide.diagram) captions.push(`[diagram] ${slide.diagram}`);
    if (slide.plot) captions.push(`[plot] ${slide.plot}`);
    captions.forEach((caption, ci) => {
      const id = `${prefix}-cap-${i}-${ci}`;
      children.push({
        type: "text",
        id,
        x: fx + 56,
        y: fy + SLIDE_H - 90 + ci * 30,
        text: caption,
        fontSize: 18,
      });
      childIds.push(id);
    });

    frame.children = childIds;
    elements.push(frame, ...children);
    frameIds.push(frameId);
  }

  return { elements, files, frameIds };
}

/**
 * Append-only note appendix: speaker notes per slide plus quiz answers.
 * Returns "" when there is nothing to append. The skill concatenates it
 * after the existing note text (never replaces).
 */
export function speakerNotesAppendix(spec: DeckSpec): string {
  const parts: string[] = [];
  const noted = spec.slides.filter((s) => s.speakerNote && s.speakerNote.trim().length > 0);
  if (noted.length) {
    const lines = noted.map((s) => `### ${s.heading}\n${(s.speakerNote ?? "").trim()}`);
    parts.push(`## Speaker notes — ${spec.title}\n\n${lines.join("\n\n")}`);
  }
  if (spec.quiz && spec.quiz.length) {
    const lines = spec.quiz.map((q, idx) => `${idx + 1}. ${q.question}\n   Answer: ${q.answer}`);
    parts.push(`## Quiz answers — ${spec.title}\n\n${lines.join("\n")}`);
  }
  return parts.length ? `\n\n${parts.join("\n\n")}\n` : "";
}

/** Slide count mentioned in a user request ("6 slides"), if any. */
export function requestedSlideCount(message: string): number | undefined {
  const m = message.match(/(\d{1,2})\s*slides?\b/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  return n >= 1 && n <= 12 ? n : undefined;
}
