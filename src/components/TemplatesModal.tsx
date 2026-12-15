import { useEffect, useRef } from "react";
import { TEMPLATE_IDS, TEMPLATE_LABELS, type TemplateId } from "@/lib/canvasElements";
import { useFocusTrap } from "@/lib/useFocusTrap";

const HINTS: Record<TemplateId, string> = {
  brainstorm: "Frame with six sticky notes for idea capture",
  flowchart: "Start → Process → Decision → End with bound connectors",
  kanban: "To Do / Doing / Done columns with cards",
  retro: "Went well / To improve / Actions columns",
  mindmap: "Centre topic with four bound branches",
};

export default function TemplatesModal({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (t: TemplateId) => void;
}) {
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, open);
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-label="Templates">
      <div ref={trapRef} className="wb-modal" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold mb-2">New board from template</div>
        {TEMPLATE_IDS.map((t) => (
          <button
            key={t}
            autoFocus={t === TEMPLATE_IDS[0]}
            className="block w-full text-left px-2 py-2 hover:bg-gray-100 dark:hover:bg-neutral-700 rounded"
            onClick={() => {
              onPick(t);
              onClose();
            }}
          >
            <div>{TEMPLATE_LABELS[t]}</div>
            <div className="text-xs text-gray-500 dark:text-gray-400">{HINTS[t]}</div>
          </button>
        ))}
        <button className="mt-2 text-sm text-gray-500 dark:text-gray-400" onClick={onClose}>
          Close (Esc)
        </button>
      </div>
    </div>
  );
}
