/**
 * Stage 6 study DB v7 (skill side): legacy localStorage → DB conversion,
 * due-card computation, SM-2-lite scheduling, due-list intent, and the
 * DB-first save path with localStorage fallback. Fake adapter; no
 * Tauri/DB needed (Rust side covered in db.rs tests).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  createStudySkill,
  dueCards,
  legacyStateToDb,
  loadStudy,
  scheduleNext,
  weakTopics,
  type StudyState,
} from "../study";
import type { SkillRunInput, StudyCardData } from "../../types";

beforeEach(() => {
  // @ts-expect-error test shim for node env
  globalThis.localStorage ??= {
    _d: new Map(),
    getItem(k: string) { return this._d.has(k) ? this._d.get(k) : null; },
    setItem(k: string, v: string) { this._d.set(k, v); },
    removeItem(k: string) { this._d.delete(k); },
  };
  (globalThis.localStorage as any)._d.clear();
});

const NOW = 1_700_000_000;
const DAY = 86400;

function card(front: string, due_at: number, over: Partial<StudyCardData> = {}): StudyCardData {
  return { front, back: "a", citation: "c", topic: "T", due_at, interval_d: 0, ease: 2.5, reps: 0, ...over };
}

describe("pure study helpers", () => {
  it("legacyStateToDb converts questions to cards and scores to topic misses", () => {
    const state: StudyState = {
      boardId: 7,
      questions: [
        { id: "q1", question: "Q1?", answer: "A1", passage: "p1", boardId: 7, topic: "Bio", weak: false },
        { id: "q2", question: "Q2?", answer: "A2", passage: "p2", boardId: 7, topic: "Bio", weak: false },
        { id: "q3", question: "Q3?", answer: "A3", passage: "p3", boardId: 7, topic: "Chem", weak: false },
      ],
      scores: { q1: { correct: 1, total: 3 }, q2: { correct: 2, total: 2 }, q3: { correct: 0, total: 1 } },
      updatedAt: "",
    };
    const { cards, topics } = legacyStateToDb(state, NOW);
    expect(cards).toHaveLength(3);
    expect(cards[0]).toMatchObject({ front: "Q1?", back: "A1", citation: "p1", topic: "Bio", due_at: NOW, ease: 2.5, reps: 0 });
    expect(topics).toEqual([
      { topic: "Bio", misses: 2 },
      { topic: "Chem", misses: 1 },
    ]);
  });

  it("dueCards filters to due_at <= now, most overdue first", () => {
    const due = dueCards([card("later", NOW + 100), card("b", NOW - 10), card("a", NOW - 500), card("exact", NOW)], NOW);
    expect(due.map((c) => c.front)).toEqual(["a", "b", "exact"]);
  });

  it("scheduleNext: miss resets, correct grows 1d → 3d → interval×ease", () => {
    const fresh = card("Q", NOW);
    const miss = scheduleNext(fresh, false, NOW);
    expect(miss).toMatchObject({ reps: 0, interval_d: 0, ease: 2.3, due_at: NOW });
    const first = scheduleNext(fresh, true, NOW);
    expect(first).toMatchObject({ reps: 1, interval_d: 1, due_at: NOW + DAY });
    const second = scheduleNext(first, true, NOW);
    expect(second).toMatchObject({ reps: 2, interval_d: 3, due_at: NOW + 3 * DAY });
    const third = scheduleNext(second, true, NOW);
    expect(third.interval_d).toBeCloseTo(3 * second.ease, 5);
    expect(third.ease).toBeGreaterThan(second.ease);
    expect(third.due_at).toBe(NOW + Math.round(third.interval_d * DAY));
  });

  it("weakTopics filters and sorts by misses desc", () => {
    expect(weakTopics([{ topic: "A", misses: 0 }, { topic: "B", misses: 3 }, { topic: "C", misses: 1 }]).map((t) => t.topic)).toEqual(["B", "C"]);
  });
});

function skillInput(
  over: Partial<Omit<SkillRunInput, "context">> & { context?: Partial<SkillRunInput["context"]> },
): SkillRunInput {
  const skill = createStudySkill();
  return {
    skill,
    mode: over.mode ?? "practice",
    message: over.message ?? "quiz me",
    context: { note: "Plants convert sunlight into energy.", canvasText: "", selection: null, boardNames: [], ...over.context },
    boardId: over.boardId ?? 1,
    llm: over.llm ?? (async () => "Q: What do plants convert sunlight into?\nA: Energy\nC: Plants convert sunlight into energy.\nT: Bio"),
  };
}

describe("study skill Stage 6 DB path", () => {
  it("due intent lists due cards VERIFIED without a model call", async () => {
    const skill = createStudySkill();
    const inp = skillInput({
      message: "what's due today?",
      llm: async () => { throw new Error("model must not be called"); },
      context: {
        studyCards: [card("Due Q", NOW - 5), card("Future Q", NOW + DAY)],
        studyTopics: [{ topic: "Bio", misses: 2 }],
        studyNowTs: NOW,
      },
    });
    const r = await skill.run(inp);
    expect(r.badge).toBe("VERIFIED");
    expect(r.message).toContain("Due Q");
    expect(r.message).not.toContain("Future Q");
    if (!skill.verifier) throw new Error("no verifier");
    const v = await skill.verifier(inp, r);
    expect(v.badge).toBe("VERIFIED");
  });

  it("quiz saves cards via DB adapter and records misses for uncited questions", async () => {
    const saved: StudyCardData[][] = [];
    const misses: string[] = [];
    const skill = createStudySkill();
    const inp = skillInput({
      llm: async () =>
        "Q: Good?\nA: Energy\nC: Plants convert sunlight into energy.\nT: Bio\n\n" +
        "Q: Bad?\nA: ???\nC: This is not in the note at all.\nT: Chem",
      context: {
        studyNowTs: NOW,
        studyTopics: [{ topic: "Bio", misses: 1 }],
        saveStudyCards: async (cs) => { saved.push(cs); },
        recordStudyMiss: async (t) => { misses.push(t); },
      },
    });
    const r = await skill.run(inp);
    expect(saved.length).toBe(1);
    expect(saved[0]).toHaveLength(2);
    expect(saved[0][0]).toMatchObject({ front: "Good?", topic: "Bio", due_at: NOW });
    expect(misses).toEqual(["Chem"]);
    expect(r.badgeEvidence.join(" ")).toContain("study database");
    expect(r.badgeEvidence.join(" ")).toContain("Weak topics so far: Bio (1)");
    expect(loadStudy(1)).toBeNull();
  });

  it("DB save failure falls back to legacy localStorage", async () => {
    const skill = createStudySkill();
    const inp = skillInput({
      context: {
        saveStudyCards: async () => { throw new Error("db locked"); },
      },
    });
    const r = await skill.run(inp);
    expect(r.badgeEvidence.join(" ")).toContain("Study database save failed");
    expect(loadStudy(1)?.questions.length).toBe(1);
  });
});
