import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { llmStream } from "@/lib/aiClient";
import { buildAskPrompt, extractiveAnswer, scoreDoc, type RetrievedDoc } from "@/lib/ask";
import { useFocusTrap } from "@/lib/useFocusTrap";

/**
 * "Ask your notes" (#22/#23): FTS5 retrieval → streamed LLM answer with
 * [n] citations → clickable source list. Stop aborts the stream and keeps
 * the partial answer. If the LLM is unreachable, falls back to extractive
 * excerpts from the same retrieved notes.
 */
export default function AskPanel({
  open,
  onClose,
  onNavigate,
  onCaptureCanvasImage,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (boardId: number) => void;
  /** PNG data URL of the current canvas, for vision models. */
  onCaptureCanvasImage?: () => Promise<string | null>;
}) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [sources, setSources] = useState<RetrievedDoc[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [includeCanvas, setIncludeCanvas] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, open);

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !abortRef.current) onClose();
    };
    window.addEventListener("keydown", h);
    return () => {
      window.removeEventListener("keydown", h);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [open, onClose]);

  if (!open) return null;

  const retrieve = async (q: string): Promise<RetrievedDoc[]> => {
    try {
      const hits = await api.search(q);
      const docs: RetrievedDoc[] = [];
      for (const hit of hits.slice(0, 5)) {
        docs.push({ board_id: hit.board_id, name: hit.name, content: await api.getNote(hit.board_id) });
      }
      if (docs.length) return docs;
    } catch {
      // fall through to local scoring
    }
    const all = await api.listNoteTexts();
    return all
      .map((n) => ({ board_id: n.board_id, name: n.name, content: n.content }))
      .filter((d) => scoreDoc(q, d.content) > 0)
      .sort((a, b) => scoreDoc(q, b.content) - scoreDoc(q, a.content))
      .slice(0, 5);
  };

  const ask = async () => {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    setAnswer("");
    setSources([]);
    setNote("");
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const docs = await retrieve(q);
      setSources(docs);
      // Vision: an attached/canvas image can answer even without note hits.
      let image: string | undefined;
      if (attachedImage) image = attachedImage;
      else if (includeCanvas && onCaptureCanvasImage) image = (await onCaptureCanvasImage().catch(() => null)) ?? undefined;
      if (!docs.length && !image) {
        setAnswer("No notes matched your question. Try different keywords.");
        return;
      }
      const prompt = docs.length
        ? buildAskPrompt(q, docs)
        : `Answer this question about the attached image/canvas screenshot. If it cannot be answered from the image, say so plainly.\n\nQuestion: ${q}`;
      try {
        const full = await llmStream(prompt, {
          signal: ctrl.signal,
          onToken: (acc) => setAnswer(acc),
          image,
        });
        setAnswer(full);
      } catch (e) {
        if (ctrl.signal.aborted || String(e) === "Error: cancelled") {
          setNote("Stopped — showing the partial answer above.");
          return;
        }
        if (String(e).includes("text-only")) {
          setNote(String(e).replace(/^Error:\s*/, ""));
          setAnswer("");
          return;
        }
        setNote(`Local AI unavailable (${String(e)}). Showing matching excerpts instead.`);
        setAnswer(extractiveAnswer(q, docs));
      }
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-label="Ask your notes">
      <div ref={trapRef} className="wb-modal w-[34rem]" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold mb-2">💬 Ask your notes</div>
        <form
          className="flex gap-1 mb-2"
          onSubmit={(e) => {
            e.preventDefault();
            void ask();
          }}
        >
          <input
            autoFocus
            className="border rounded flex-1 px-2 py-1 min-w-0"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask across all boards and notes…"
            aria-label="Question"
          />
          {busy ? (
            <button type="button" className="border border-red-400 text-red-600 rounded px-3 py-1" onClick={() => abortRef.current?.abort()}>
              ■ Stop
            </button>
          ) : (
            <button type="submit" className="bg-black text-white rounded px-3 py-1 disabled:opacity-50 dark:bg-white dark:text-black" disabled={!question.trim()}>
              Ask
            </button>
          )}
        </form>
        <div className="flex items-center gap-2 mb-2 flex-wrap text-xs">
          <button
            type="button"
            className="border rounded px-2 py-1 disabled:opacity-50"
            disabled={busy || !!attachedImage}
            onClick={() => fileRef.current?.click()}
            title="Attach an image for a vision model to look at"
          >
            📷 Attach image
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            aria-label="Attach image file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const r = new FileReader();
              r.onload = () => setAttachedImage(String(r.result));
              r.onerror = () => setNote("Could not read that image file.");
              r.readAsDataURL(f);
              e.target.value = "";
            }}
          />
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={includeCanvas}
              disabled={busy || !onCaptureCanvasImage || !!attachedImage}
              onChange={(e) => setIncludeCanvas(e.target.checked)}
            />
            Look at current canvas
          </label>
          {attachedImage && (
            <span className="flex items-center gap-1">
              <img src={attachedImage} alt="Attached" className="h-8 w-8 object-cover border rounded" />
              <button type="button" className="border rounded px-1" onClick={() => setAttachedImage(null)} aria-label="Remove attached image">
                ✕
              </button>
            </span>
          )}
        </div>
        {note && <div className="text-xs text-gray-500 dark:text-gray-400 mb-2">{note}</div>}
        {answer && (
          <div className="border rounded p-2 mb-2 max-h-72 overflow-auto whitespace-pre-wrap text-sm" aria-live="polite">
            {answer}
            {busy && <span className="opacity-60"> ▋</span>}
          </div>
        )}
        {sources.length > 0 && (
          <div className="text-xs">
            <div className="font-bold mb-1">Sources</div>
            <ol className="list-decimal ml-4 space-y-0.5">
              {sources.map((s, i) => (
                <li key={s.board_id}>
                  <button
                    className="hover:underline text-left"
                    onClick={() => {
                      onNavigate(s.board_id);
                      onClose();
                    }}
                  >
                    [{i + 1}] {s.name}
                  </button>
                </li>
              ))}
            </ol>
          </div>
        )}
        <button className="mt-3 text-sm text-gray-500 dark:text-gray-400" onClick={onClose} disabled={busy}>
          Close (Esc)
        </button>
        <p className="text-[11px] text-gray-400 mt-1">Retrieval: SQLite FTS5 over board names + notes (this app's search index) — fully offline.</p>
      </div>
    </div>
  );
}
