import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { presentationSteps, type AnyEl } from "@/lib/canvasElements";
import { useFocusTrap } from "@/lib/useFocusTrap";

/** Full-screen (overlay) presentation: steps through frames in reading
 * order, moving the Excalidraw viewport to fit each step. The overlay is
 * click-through except for its controls, so the board stays visible. */
export default function PresentationMode({
  open,
  elements,
  onViewport,
  onClose,
}: {
  open: boolean;
  elements: AnyEl[];
  onViewport: (step: { x: number; y: number; width: number; height: number }) => void;
  onClose: () => void;
}) {
  const steps = useMemo(() => presentationSteps(elements), [elements]);
  const [index, setIndex] = useState(0);
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, open);

  const go = useCallback(
    (i: number) => {
      const clamped = Math.max(0, Math.min(i, steps.length - 1));
      setIndex(clamped);
      onViewport(steps[clamped]);
    },
    [steps, onViewport],
  );

  useEffect(() => {
    if (!open) return;
    setIndex(0);
    onViewport(steps[0]);
    document.documentElement.requestFullscreen?.().catch(() => undefined);
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
        e.preventDefault();
        go(index + 1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        go(index - 1);
      }
    };
    window.addEventListener("keydown", h);
    return () => {
      window.removeEventListener("keydown", h);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
    // steps[0] intentional: re-run only on open
    // deps intentionally scoped (see comment above)
  }, [open]);

  if (!open) return null;
  const step = steps[index];
  return (
    <div className="fixed inset-0 z-50 pointer-events-none" role="dialog" aria-modal="true" aria-label="Presentation mode">
      <div ref={trapRef} className="absolute top-3 left-1/2 -translate-x-1/2 bg-black/80 text-white rounded px-3 py-2 pointer-events-auto flex items-center gap-3">
        <button className="px-2" onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous frame">
          ‹ Prev
        </button>
        <span aria-live="polite">
          {step.name} — {index + 1} / {steps.length}
        </span>
        <button className="px-2" onClick={() => go(index + 1)} disabled={index === steps.length - 1} aria-label="Next frame">
          Next ›
        </button>
        <button className="px-2" onClick={onClose} aria-label="Exit presentation">
          ✕ Esc
        </button>
      </div>
      <button className="absolute left-0 top-0 h-full w-1/4 pointer-events-auto" aria-label="Previous frame" onClick={() => go(index - 1)} />
      <button className="absolute right-0 top-0 h-full w-1/4 pointer-events-auto" aria-label="Next frame" onClick={() => go(index + 1)} />
    </div>
  );
}
