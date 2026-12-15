/**
 * "Ask your notes" retrieval (#22).
 *
 * Retrieval strategy (offline, no embeddings model needed): reuse the
 * existing SQLite FTS5 index — the question's terms are matched against
 * board names + note text (already maintained by Db::search). Top hits'
 * notes become numbered sources; if FTS returns nothing, all notes are
 * term-scored locally as a fallback. The LLM answers from those excerpts
 * and must cite them as [n]; the UI lists the same sources by board name.
 * When the LLM is unavailable, `extractiveAnswer` returns the most
 * relevant sentences itself, so the panel still answers from your notes.
 */

export type RetrievedDoc = {
  board_id: number;
  name: string;
  /** Note text (or excerpt) used as the source body. */
  content: string;
};

export function tokenize(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length > 2),
    ),
  );
}

/** Term-overlap score of a document for a question (fallback ranking). */
export function scoreDoc(question: string, content: string): number {
  const terms = tokenize(question);
  if (!terms.length) return 0;
  const lower = content.toLowerCase();
  let score = 0;
  for (const t of terms) {
    let idx = lower.indexOf(t);
    while (idx >= 0) {
      score += 1;
      idx = lower.indexOf(t, idx + t.length);
    }
  }
  return score;
}

/** Excerpt around the first query-term hit (or the head of the note). */
export function excerptFor(content: string, question: string, radius = 240): string {
  const terms = tokenize(question);
  const lower = content.toLowerCase();
  let best = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i >= 0 && (best < 0 || i < best)) best = i;
  }
  if (best < 0) return content.slice(0, radius * 2);
  const start = Math.max(0, best - radius);
  const end = Math.min(content.length, best + radius);
  return `${start > 0 ? "…" : ""}${content.slice(start, end)}${end < content.length ? "…" : ""}`;
}

/** Numbered source block for the prompt, with board-name citations. */
export function buildAskContext(docs: RetrievedDoc[], question: string): string {
  return docs
    .map((d, i) => `[${i + 1}] Board: ${d.name}\n${excerptFor(d.content, question, 600)}`)
    .join("\n\n---\n\n");
}

export function buildAskPrompt(question: string, docs: RetrievedDoc[]): string {
  return (
    `Answer the question using ONLY the sources below. Cite sources as [n] using the source numbers. ` +
    `If the sources do not contain the answer, say so plainly.\n\n` +
    `Question: ${question}\n\nSources:\n${buildAskContext(docs, question)}`
  );
}

/**
 * Extractive fallback (no LLM): the sentences/snippets of the best-scoring
 * sources that contain query terms, each cited by board name.
 */
export function extractiveAnswer(question: string, docs: RetrievedDoc[]): string {
  const ranked = docs
    .map((d) => ({ doc: d, score: scoreDoc(question, d.content) }))
    .sort((a, b) => b.score - a.score)
    .filter((r) => r.score > 0)
    .slice(0, 3);
  if (!ranked.length) {
    return "No notes matched your question. Try different keywords, or check that your notes contain the topic.";
  }
  const lines = ranked.map((r, i) => {
    const ex = excerptFor(r.doc.content, question, 160).replace(/\s+/g, " ").trim();
    return `${i + 1}. (${r.doc.name}) ${ex}`;
  });
  return `The local AI is unavailable, so here are the most relevant excerpts from your notes:\n\n${lines.join("\n\n")}`;
}
