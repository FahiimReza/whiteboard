import { useEffect, useRef, useState } from "react";
import { useFocusTrap } from "@/lib/useFocusTrap";

export type AiActionId = "cluster" | "summarize" | "flowchart" | "rewrite";

const ACTIONS: { id: AiActionId; label: string; hint: string }[] = [
  { id: "cluster", label: "Cluster & Organize", hint: "Group canvas text into topic columns" },
  { id: "summarize", label: "Summarize & Extract Tasks", hint: "Append a summary + checklist to the note" },
  { id: "flowchart", label: "Generate Flowchart", hint: "Draw a flowchart from the note/canvas text" },
  { id: "rewrite", label: "Expand / Rewrite Note", hint: "Rewrite the note with clearer structure" },
];

export default function AiCommandPalette({
  open,
  onClose,
  onAction,
  onStop,
}: {
  open: boolean;
  onClose: () => void;
  onAction: (a: AiActionId) => Promise<void>;
  onStop?: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, open);

  useEffect(() => {
    if (!open) return;
    setError("");
    setBusy(null);
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);

  if (!open) return null;

  const run = async (id: AiActionId) => {
    setBusy(id);
    setError("");
    try {
      await onAction(id);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-label="AI actions">
      <div ref={trapRef} className="wb-modal" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold mb-2">AI Actions</div>
        {ACTIONS.map((a) => (
          <button
            key={a.id}
            disabled={busy !== null}
            className="block w-full text-left px-2 py-2 hover:bg-gray-100 rounded disabled:opacity-50"
            onClick={() => run(a.id)}
          >
            <div>{busy === a.id ? "Working…" : a.label}</div>
            <div className="text-xs text-gray-500">{a.hint}</div>
          </button>
        ))}
        {error && <div className="mt-2 text-sm text-red-600 break-words">{error}</div>}
        {busy && onStop && (
          <button className="mt-2 border border-red-400 text-red-600 rounded px-2 py-1 text-sm" onClick={onStop}>
            ■ Stop generation
          </button>
        )}
        <button className="mt-2 text-sm text-gray-500" onClick={onClose} disabled={busy !== null}>
          Close (Esc)
        </button>
      </div>
    </div>
  );
}
