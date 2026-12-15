import { useEffect, useRef } from "react";
import type { Board } from "@/lib/api";
import { confirmAsync } from "@/lib/confirm";
import { useFocusTrap } from "@/lib/useFocusTrap";

export default function TrashModal({
  open,
  trash,
  onClose,
  onRestore,
  onPermanentDelete,
}: {
  open: boolean;
  trash: Board[];
  onClose: () => void;
  onRestore: (id: number) => void;
  onPermanentDelete: (id: number) => void;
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
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-label="Trash">
      <div ref={trapRef} className="wb-modal" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold mb-2">🗑 Trash</div>
        {trash.length === 0 && <p className="text-sm text-gray-500 dark:text-gray-400">Trash is empty. Deleted boards land here first and can be restored.</p>}
        <div className="space-y-1 max-h-72 overflow-auto">
          {trash.map((b) => (
            <div key={b.id} className="flex items-center gap-2 border rounded px-2 py-1">
              <span className="flex-1 truncate text-sm">{b.name}</span>
              <button className="border rounded px-2 py-0.5 text-xs" onClick={() => onRestore(b.id)}>
                Restore
              </button>
              <button
                className="border border-red-400 text-red-600 rounded px-2 py-0.5 text-xs"
                onClick={async () => {
                  if (await confirmAsync(`Permanently delete "${b.name}"? This cannot be undone.`)) onPermanentDelete(b.id);
                }}
              >
                Delete forever
              </button>
            </div>
          ))}
        </div>
        <button autoFocus className="mt-3 border rounded px-3 py-1 text-sm" onClick={onClose}>
          Close (Esc)
        </button>
      </div>
    </div>
  );
}
