/**
 * Study skill — Stage 2.6.
 *
 * Generates flashcards, quizzes and a concept map from the user's notes.
 * Every question cites the exact note passage it came from; the verifier
 * checks the quote exists in the source (quote-exists → VERIFIED). Weak
 * topics are tracked per board in localStorage and included in backups.
 */

import type { Badge, Skill, SkillRunInput, SkillResult } from "@/lib/agent/types";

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

function quoteExists(passage: string, source: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return norm(source).includes(norm(passage));
}

export function createStudySkill(): Skill {
  const id = "study";

  const run = async (input: SkillRunInput): Promise<SkillResult> => {
    const { message, context, mode, boardId } = input;
    const note = context.note;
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

    const m = message.toLowerCase();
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
      if (boardId != null) {
        const state = loadStudy(boardId) || { boardId, questions: [], scores: {}, updatedAt: "" };
        state.questions = [...state.questions, ...questions];
        saveStudy(state);
        evidence.push(`Saved ${questions.length} question(s) to local study state (board ${boardId}).`);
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
    description: "Flashcards, quizzes and concept maps from your notes; every question cites its source passage; weak topics tracked per board.",
    detect: {
      keywords: ["quiz", "flashcard", "test me", "concept map", "study", "revise"],
      patterns: [/quiz|flashcard|test me|concept map|study/i],
      requiresContent: true,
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
