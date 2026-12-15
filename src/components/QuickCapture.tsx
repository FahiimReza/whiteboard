import { useEffect, useRef, useState } from "react";
import { useFocusTrap } from "@/lib/useFocusTrap";

/** Quick capture (#25): title + body → a new board whose note is the body. */
export default function QuickCapture({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (title: string, body: string) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, open);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setBody("");
    setError("");
    setBusy(false);
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);

  if (!open) return null;

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await onCreate(title.trim() || "Quick note", body);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-label="Quick capture">
      <div ref={trapRef} className="wb-modal" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold mb-2">⚡ Quick capture</div>
        <label className="block text-sm mb-2">
          Title
          <input
            autoFocus
            className="border rounded w-full px-2 py-1 dark:bg-neutral-800 dark:border-neutral-600"
            value={title}
            placeholder="Quick note"
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
            }}
          />
        </label>
        <label className="block text-sm mb-2">
          Note
          <textarea
            className="border rounded w-full px-2 py-1 h-32 dark:bg-neutral-800 dark:border-neutral-600"
            value={body}
            placeholder="Capture the thought, refine later…"
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
            }}
          />
        </label>
        {error && <div className="text-sm text-red-600 mb-2 break-words">{error}</div>}
        <div className="flex gap-2">
          <button className="bg-black text-white rounded px-3 py-1 disabled:opacity-50 dark:bg-white dark:text-black" disabled={busy} onClick={() => void submit()}>
            {busy ? "Saving…" : "Create note"}
          </button>
          <button className="border rounded px-3 py-1" onClick={onClose} disabled={busy}>
            Cancel (Esc)
          </button>
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">Ctrl+Enter saves. Creates a board + note and switches to it.</p>
      </div>
    </div>
  );
}
