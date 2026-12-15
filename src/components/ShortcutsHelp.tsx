import { useEffect, useRef } from "react";
import { SHORTCUTS } from "@/lib/shortcuts";
import { useFocusTrap } from "@/lib/useFocusTrap";

export default function ShortcutsHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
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
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
      <div ref={trapRef} className="wb-modal" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold mb-2">Keyboard shortcuts</div>
        <table className="w-full text-sm">
          <tbody>
            {SHORTCUTS.map((s) => (
              <tr key={s.id} className="border-b dark:border-neutral-700">
                <td className="py-1 pr-3 whitespace-nowrap font-mono text-xs">{s.keys}</td>
                <td className="py-1">{s.action}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
          Inside the canvas, Excalidraw shortcuts also apply (e.g. V select, H hand/pan, R rectangle, O ellipse,
          A arrow, L line, P pen, F frame, Ctrl+wheel zoom).
        </p>
        <button autoFocus className="mt-3 border rounded px-3 py-1" onClick={onClose}>
          Close (Esc)
        </button>
      </div>
    </div>
  );
}
