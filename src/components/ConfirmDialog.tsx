import { useEffect, useRef, useState } from "react";
import { resolveConfirm, type ConfirmRequest } from "@/lib/confirm";
import { useFocusTrap } from "@/lib/useFocusTrap";

/** In-app confirmation dialog (#1): replaces window.confirm everywhere.
 * Mounted once in App; triggered via confirmAsync(). Cancel has initial
 * focus (safe default for destructive actions); Esc cancels. */
export default function ConfirmDialog() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, request != null);

  useEffect(() => {
    const h = (e: Event) => setRequest((e as CustomEvent<ConfirmRequest>).detail);
    window.addEventListener("wb:confirm", h);
    return () => window.removeEventListener("wb:confirm", h);
  }, []);

  useEffect(() => {
    if (!request) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        setRequest(null);
        resolveConfirm(false);
      }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [request]);

  if (!request) return null;
  const answer = (v: boolean) => {
    setRequest(null);
    resolveConfirm(v);
  };

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-[70]"
      role="alertdialog"
      aria-modal="true"
      aria-label="Please confirm"
      onClick={() => answer(false)}
    >
      <div ref={trapRef} className="wb-modal w-[24rem]" onClick={(e) => e.stopPropagation()}>
        <p className="text-sm mb-3">{request.message}</p>
        <div className="flex gap-2 justify-end">
          <button autoFocus className="border rounded px-3 py-1 text-sm" onClick={() => answer(false)}>
            Cancel
          </button>
          <button className="bg-red-600 text-white rounded px-3 py-1 text-sm" onClick={() => answer(true)}>
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}
