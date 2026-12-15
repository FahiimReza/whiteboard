import { useEffect, useRef } from "react";
import { summarizeChange, type BoardSnapshot, type ProposedChange } from "@/lib/aiChange";
import { useFocusTrap } from "@/lib/useFocusTrap";

export default function AiPreviewModal({
  proposed,
  before,
  onAccept,
  onReject,
}: {
  proposed: ProposedChange | null;
  before: BoardSnapshot;
  onAccept: () => void;
  onReject: () => void;
}) {
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, proposed != null);
  useEffect(() => {
    if (!proposed) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onReject();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [proposed, onReject]);

  if (!proposed) return null;
  const noteChanged = proposed.note != null && proposed.note !== before.note;
  return (
    <div
      className="fixed inset-0 bg-black/40 flex items-center justify-center z-50"
      role="dialog"
      aria-modal="true"
      aria-label="Preview AI change"
      onClick={onReject}
    >
      <div ref={trapRef} className="wb-modal w-[36rem]" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold mb-1">Preview: {proposed.label}</div>
        <p className="text-sm text-gray-600 dark:text-gray-300 mb-2">
          {summarizeChange({ elementCount: before.elements.length, note: before.note }, proposed)}. Nothing has
          changed yet — accepting applies it as one undoable step.
        </p>
        {noteChanged && (
          <div className="grid grid-cols-2 gap-2 mb-2">
            <div>
              <div className="text-xs font-bold mb-1">Before</div>
              <pre className="border rounded p-2 text-xs h-48 overflow-auto whitespace-pre-wrap">{before.note || "(empty)"}</pre>
            </div>
            <div>
              <div className="text-xs font-bold mb-1">After</div>
              <pre className="border rounded p-2 text-xs h-48 overflow-auto whitespace-pre-wrap">{proposed.note}</pre>
            </div>
          </div>
        )}
        <div className="flex gap-2">
          <button autoFocus className="bg-black text-white rounded px-3 py-1 dark:bg-white dark:text-black" onClick={onAccept}>
            Accept change
          </button>
          <button className="border rounded px-3 py-1" onClick={onReject}>
            Reject (Esc)
          </button>
        </div>
      </div>
    </div>
  );
}
