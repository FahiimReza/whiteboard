import { useEffect, useRef, useState } from "react";
import { benchmarkSteps, formatHeapMB } from "@/lib/perf";
import { useFocusTrap } from "@/lib/useFocusTrap";

/** Performance panel (#30): startup timing (recorded by App when boards
 * finish loading), JS heap if the WebView exposes it, live element count,
 * and a 1000-element steps benchmark. */
export default function PerfModal({
  open,
  onClose,
  startupMs,
  elementCount,
}: {
  open: boolean;
  onClose: () => void;
  startupMs: number | null;
  elementCount: number;
}) {
  const [benchMs, setBenchMs] = useState<number | null>(null);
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

  const heap = (performance as any).memory?.usedJSHeapSize as number | undefined;
  const nav = performance.getEntriesByType?.("navigation")?.[0] as PerformanceNavigationTiming | undefined;

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-label="Performance">
      <div ref={trapRef} className="wb-modal" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold mb-2">📊 Performance</div>
        <dl className="text-sm space-y-1">
          <div className="flex justify-between gap-4">
            <dt className="opacity-70">Time to boards loaded</dt>
            <dd>{startupMs != null ? `${startupMs.toFixed(0)} ms` : "not recorded yet"}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="opacity-70">Document load</dt>
            <dd>{nav ? `${nav.loadEventEnd.toFixed(0)} ms` : "n/a"}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="opacity-70">JS heap used</dt>
            <dd>{formatHeapMB(heap)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="opacity-70">Live canvas elements</dt>
            <dd>{elementCount}</dd>
          </div>
        </dl>
        <div className="mt-3">
          <button
            className="border rounded px-2 py-1 text-sm"
            onClick={() => setBenchMs(benchmarkSteps(1000))}
          >
            Benchmark 1000 elements
          </button>
          {benchMs != null && (
            <span className="text-sm ml-2">{benchMs.toFixed(2)} ms per pass (steps + serialize) over 1000 elements</span>
          )}
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
          Anything over ~16 ms per pass would risk visible jank; heap/startup numbers are this WebView's own
          measurements, not estimates.
        </p>
        <button autoFocus className="mt-3 border rounded px-3 py-1 text-sm" onClick={onClose}>
          Close (Esc)
        </button>
      </div>
    </div>
  );
}
