/**
 * Study skill — Stage 2.6; DB-backed Stage 6.
 *
 * Generates flashcards, quizzes and a concept map from the user's notes.
 * Every question cites the exact note passage it came from; the verifier
 * checks the quote exists in the source (quote-exists → VERIFIED).
 *
 * Stage 6: cards live in DB v7 (`study_cards`/`study_topics`) with spaced
 * repetition (due_at/interval/ease/reps) and weak-topic miss counters.
 * The app wires DB access through SkillContext; without it (unit tests,
 * older hosts) the skill falls back to the legacy per-board localStorage
 * state, which `legacyStateToDb` migrates one-time into the database.
 */

import type { Badge, Skill, SkillRunInput, SkillResult, StudyCardData, StudyTopicData } from "@/lib/agent/types";

export type StudyQuestion = {
  id: string;
  question: string;
  answer: string;
  passage: string;          // verbatim quote from the notes
  boardId: number;
  topic: string;
  weak: boolean;
};

export type StudyState = {
  boardId: number;
  questions: StudyQuestion[];
  scores: Record<string, { correct: number; total: number }>;
  updatedAt: string;
};

const STUDY_PREFIX = "wb_study_";

export function studyKey(boardId: number): string {
  return `${STUDY_PREFIX}${boardId}`;
}

export function loadStudy(boardId: number): StudyState | null {
  try {
    const raw = localStorage.getItem(studyKey(boardId));
    if (!raw) return null;
    return JSON.parse(raw) as StudyState;
  } catch {
    return null;
  }
}

export function saveStudy(state: StudyState): void {
  try {
    state.updatedAt = new Date().toISOString();
    localStorage.setItem(studyKey(state.boardId), JSON.stringify(state));
  } catch {
    // quota/unavailable — silent
  }
}

export function clearStudy(boardId: number): void {
  try {
    localStorage.removeItem(studyKey(boardId));
  } catch {
    // silent
  }
}

/** Verbatim (whitespace/case-normalized) passage check shared by study + research. */
export function quoteExists(passage: string, source: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return norm(source).includes(norm(passage));
}

/** A freshly generated question becomes a card due immediately (first review). */
export function questionToCard(q: StudyQuestion, nowTs: number): StudyCardData {
  return {
    front: q.question,
    back: q.answer,
    citation: q.passage,
    topic: q.topic || "General",
    due_at: nowTs,
    interval_d: 0,
    ease: 2.5,
    reps: 0,
  };
}

/** One-time migration of legacy localStorage study state into DB v7 rows.
 *  Topic misses come from recorded scores (total − correct, per question). */
export function legacyStateToDb(state: StudyState, nowTs: number): { cards: StudyCardData[]; topics: StudyTopicData[] } {
  const cards = state.questions.map((q) => questionToCard(q, nowTs));
  const misses = new Map<string, number>();
  for (const q of state.questions) {
    const s = state.scores[q.id];
    const m = s ? Math.max(0, s.total - s.correct) : 0;
    if (m > 0) {
      const topic = q.topic || "General";
      misses.set(topic, (misses.get(topic) ?? 0) + m);
    }
  }
  const topics = [...misses.entries()]
    .map(([topic, missCount]) => ({ topic, misses: missCount }))
    .sort((a, b) => b.misses - a.misses || a.topic.localeCompare(b.topic));
  return { cards, topics };
}

/** Cards whose review time has come, most overdue first. Pure. */
export function dueCards(cards: StudyCardData[], nowTs: number): StudyCardData[] {
  return cards
    .filter((c) => c.due_at <= nowTs)
    .sort((a, b) => a.due_at - b.due_at || a.front.localeCompare(b.front));
}

/** SM-2-lite scheduling: correct answers grow the interval (1d → 3d →
 *  interval×ease) and ease; a miss resets reps with a lower ease. Pure. */
export function scheduleNext(card: StudyCardData, correct: boolean, nowTs: number): StudyCardData {
  if (!correct) {
    return {
      ...card,
      reps: 0,
      interval_d: 0,
      ease: Math.max(1.3, Math.round((card.ease - 0.2) * 100) / 100),
      due_at: nowTs,
    };
  }
  const interval_d =
    card.reps === 0 ? 1 : card.reps === 1 ? 3 : Math.max(1, Math.round(card.interval_d * card.ease * 10) / 10);
  return {
    ...card,
    reps: card.reps + 1,
    interval_d,
    ease: Math.min(2.8, Math.round((card.ease + 0.05) * 100) / 100),
    due_at: nowTs + Math.round(interval_d * 86400),
  };
}

/** Topics with at least one recorded miss, worst first. Pure. */
export function weakTopics(topics: StudyTopicData[], minMisses = 1): StudyTopicData[] {
  return topics
    .filter((t) => t.misses >= minMisses)
    .sort((a, b) => b.misses - a.misses || a.topic.localeCompare(b.topic));
}

export function createStudySkill(): Skill {
  const id = "study";

  const run = async (input: SkillRunInput): Promise<SkillResult> => {
    const { message, context, mode, boardId } = input;
    const note = context.note;
    const m = message.toLowerCase();
    const nowTs = context.studyNowTs ?? Math.floor(Date.now() / 1000);

    // Stage 6: "what's due today" — computed from scheduled card times,
    // no model call. Works even when the note is currently empty.
    if (/\bdue\b/.test(m) || m.includes("review today")) {
      let cards = context.studyCards;
      if (!cards && boardId != null) {
        const legacy = loadStudy(boardId);
        if (legacy) cards = legacyStateToDb(legacy, nowTs).cards;
      }
      const all = cards ?? [];
      const due = dueCards(all, nowTs);
      const weak = weakTopics(context.studyTopics ?? []);
      const shown = due.slice(0, 20);
      const dueMessage = due.length
        ? `Due for review today (${due.length} card${due.length === 1 ? "" : "s"}):\n${shown.map((c) => `- ${c.front} (${c.topic})`).join("\n")}${due.length > shown.length ? `\n…and ${due.length - shown.length} more` : ""}`
        : "Nothing is due today — every study card is scheduled for later.";
      return {
        change: undefined,
        message: dueMessage,
        badge: "VERIFIED",
        badgeEvidence: [
          `${due.length} of ${all.length} card(s) due (due_at ≤ now).`,
          ...(weak.length ? [`Weak topics: ${weak.map((w) => `${w.topic} (${w.misses} miss${w.misses === 1 ? "" : "es"})`).join("; ")}`] : []),
          "VERIFIED: due list computed from scheduled card times, not model judgment.",
        ],
        repairs: 0,
        extra: { due: true, cards: due, weakTopics: weak },
      };
    }

    if (!note.trim()) {
      return {
        change: undefined,
        message: "No notes to study from — write something first.",
        badge: "UNVERIFIED",
        badgeEvidence: ["Empty note."],
        repairs: 0,
      };
    }
    const llm = input.llm;
    if (!llm) {
      return {
        change: undefined,
        message: "No model callback provided to the study skill.",
        badge: "UNVERIFIED",
        badgeEvidence: ["Missing llm callback."],
        repairs: 0,
      };
    }

    const wantQuiz = m.includes("quiz") || m.includes("flashcard") || m.includes("test me");
    const wantMap = m.includes("concept map") || m.includes("mind map");

    let result: string;
    let badge: Badge;
    let evidence: string[];
    let changeText: string;

    if (wantQuiz || wantMap || mode === "practice") {
      const prompt =
        `From the note below, generate 5 quiz questions. For each question: ` +
        `Q: <question>\nA: <short answer>\nC: <verbatim passage from the note the question came from>\nT: <topic>\n\n` +
        `Every question must cite a verbatim passage (C:) that exists exactly in the note. Do not invent facts.\n\n---\n${note}\n---`;
      result = await llm(prompt);
      const questions = parseQuestions(result, boardId ?? 0);
      const cited = questions.filter((q) => q.passage.length > 0 && quoteExists(q.passage, note));
      badge = cited.length === questions.length && questions.length > 0 ? "VERIFIED" : "UNVERIFIED";
      evidence = [
        `${questions.length} question(s) generated.`,
        `${cited.length}/${questions.length} cite a verbatim passage from the notes.`,
      ];
      changeText = `\n\n## Quiz\n\n${result}`;
      // Stage 6: persist cards to DB v7 when the host wired it; legacy
      // localStorage remains the fallback (and the failure fallback).
      const newCards = questions.map((q) => questionToCard(q, nowTs));
      let savedToDb = false;
      let dbAttempted = false;
      if (context.saveStudyCards && newCards.length) {
        dbAttempted = true;
        try {
          await context.saveStudyCards(newCards);
          savedToDb = true;
          evidence.push(`Saved ${newCards.length} card(s) to the study database (board ${boardId}).`);
        } catch {
          evidence.push("Study database save failed — kept in local study state instead.");
        }
      }
      if (!savedToDb && boardId != null) {
        const state = loadStudy(boardId) || { boardId, questions: [], scores: {}, updatedAt: "" };
        state.questions = [...state.questions, ...questions];
        saveStudy(state);
        if (!dbAttempted) {
          evidence.push(`Saved ${questions.length} question(s) to local study state (board ${boardId}).`);
        }
      }
      // Weak-topics: uncited questions count as a miss for their topic.
      const missTopics = [...new Set(questions.filter((q) => !(q.passage.length > 0 && quoteExists(q.passage, note))).map((q) => q.topic || "General"))];
      if (context.recordStudyMiss && missTopics.length) {
        for (const t of missTopics) {
          try {
            await context.recordStudyMiss(t);
          } catch {
            // evidence below still reports the attempt honestly
          }
        }
        evidence.push(`Recorded topic miss(es) for uncited question(s): ${missTopics.join(", ")}.`);
      }
      const weak = weakTopics(context.studyTopics ?? []);
      if (weak.length) {
        evidence.push(`Weak topics so far: ${weak.map((w) => `${w.topic} (${w.misses})`).join("; ")}.`);
      }
    } else {
      const prompt =
        `Create a concept map (text layout) from the following note: main concept in the center, ` +
        `branches for key ideas, with short labels. Use only facts from the note.\n\n---\n${note}\n---`;
      result = await llm(prompt);
      badge = "UNVERIFIED";
      evidence = ["Concept map is model judgment — check it against your notes."];
      changeText = `\n\n## Concept Map\n\n${result}`;
    }

    let messageOut: string;
    if (mode === "check") {
      messageOut = `Study check: ${evidence.join(" ")} No change applied.`;
    } else if (mode === "hint") {
      messageOut = `Hint: I can turn your notes into quiz questions, each cited to the passage it came from.`;
    } else if (mode === "outline") {
      messageOut = `Study outline:\n- Extract key concepts\n- Generate questions with cited passages\n- Track weak topics per board`;
    } else {
      messageOut = `Study material ready: ${evidence.join(" ")}`;
    }

    return {
      change: changeText ? { label: "Study", note: note + changeText, summary: messageOut } : undefined,
      message: messageOut,
      badge,
      badgeEvidence: evidence,
      repairs: 0,
      extra: { questions: wantQuiz ? parseQuestions(result, boardId ?? 0) : undefined },
    };
  };

  const verifier = async (input: SkillRunInput, result: SkillResult): Promise<SkillResult> => {
    // Due-list results are computed from card times, not model citations.
    if (result.extra?.due) return result;
    // Check citations against the ORIGINAL note, not the proposed note
    // (which contains the generated quiz itself — a self-referential check).
    const source = input.context.note;
    const questions = parseQuestions(result.change?.note ?? "", 0);
    let cited = 0;
    const problems: string[] = [];
    for (const q of questions) {
      if (q.passage.length > 0 && quoteExists(q.passage, source)) cited += 1;
      else problems.push(q.question.slice(0, 60));
    }
    const ok = questions.length > 0 && cited === questions.length;
    return {
      ...result,
      badge: ok ? "VERIFIED" : "UNVERIFIED",
      badgeEvidence: [
        `${cited}/${questions.length} questions cite a verbatim passage from the notes.`,
        ...(problems.length ? [`Uncited: ${problems.join("; ")}`] : []),
        ok ? "VERIFIED: every question traces to the notes." : "UNVERIFIED: some questions lack a source passage.",
      ],
      repairs: result.repairs ?? 0,
    };
  };

  return {
    id,
    name: "Study",
    description: "Flashcards, quizzes and concept maps from your notes; every question cites its source passage; spaced-repetition due list and weak topics tracked per board (DB-backed).",
    detect: {
      keywords: ["quiz", "flashcard", "test me", "concept map", "study", "revise", "due today", "what's due"],
      patterns: [/quiz|flashcard|test me|concept map|study|due today|what'?s due/i],
      // false: the due-list intent works from cards alone, even with an empty note
      requiresContent: false,
    },
    systemGuidance:
      "You are the Study skill. Generate questions/flashcards from the notes only. " +
      "Every question must cite a verbatim passage from the note. Never invent facts.",
    tools: ["read-note", "propose-change", "ask-user"],
    modes: ["do", "hint", "check", "practice", "outline"],
    verifier,
    examples: ["quiz me", "make flashcards", "concept map"],
    run,
  };
}

function parseQuestions(text: string, boardId: number): StudyQuestion[] {
  const questions: StudyQuestion[] = [];
  const blocks = text.split(/\n(?=Q:|q:)/);
  for (const block of blocks) {
    const qm = block.match(/^Q:\s*(.+)$/im);
    const am = block.match(/^A:\s*(.+)$/im);
    const cm = block.match(/^C:\s*(.+)$/im);
    const tm = block.match(/^T:\s*(.+)$/im);
    if (!qm || !am) continue;
    questions.push({
      id: `study-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      question: qm[1].trim(),
      answer: am[1].trim(),
      passage: (cm ? cm[1] : "").trim(),
      boardId,
      topic: (tm ? tm[1] : "General").trim(),
      weak: false,
    });
  }
  return questions;
}
