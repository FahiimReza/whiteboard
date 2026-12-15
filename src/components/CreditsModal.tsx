import { useEffect, useMemo, useRef, useState } from "react";
import { useFocusTrap } from "@/lib/useFocusTrap";
import type { Credit } from "@/lib/credits.generated";

export default function CreditsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [credits, setCredits] = useState<Credit[] | null>(null);
  const [filter, setFilter] = useState("");
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, open);

  useEffect(() => {
    if (!open) return;
    setFilter("");
    let cancelled = false;
    // Lazy: the generated list is ~1000 entries; only load it when opened.
    import("@/lib/credits.generated").then((m) => {
      if (!cancelled) setCredits(m.CREDITS);
    });
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Layered over Settings: close only this dialog (see ConfirmDialog).
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", h, true);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", h, true);
    };
  }, [open, onClose]);

  const shown = useMemo(() => {
    if (!credits) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return credits;
    return credits.filter(
      (c) => c.name.toLowerCase().includes(q) || c.license.toLowerCase().includes(q) || c.source.toLowerCase().includes(q),
    );
  }, [credits, filter]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-[60]" role="dialog" aria-modal="true" aria-label="Credits and licenses">
      <div ref={trapRef} className="wb-modal space-y-2" style={{ width: "min(720px, 92vw)" }}>
        <div className="font-bold">Credits &amp; licenses</div>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          whiteboard is MIT licensed (see LICENSE). Third-party components are listed below with their license
          identifiers (generated from package-lock.json and Cargo metadata by scripts/gen-credits.mjs). Full
          license texts for the bundled llama.cpp sidecar and the downloadable Qwen model are recorded in the
          repo under licenses/. JSZip is used under its MIT terms.
        </p>
        <input
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter by name, license, or source…"
          aria-label="Filter credits"
          className="border rounded w-full px-1 py-1 text-sm dark:bg-neutral-800 dark:border-neutral-600"
        />
        <div className="overflow-y-auto max-h-[55vh] border rounded dark:border-neutral-600" tabIndex={0} aria-label="Component licenses">
          {!credits ? (
            <p className="p-2 text-sm">Loading…</p>
          ) : shown.length === 0 ? (
            <p className="p-2 text-sm">No components match.</p>
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left border-b dark:border-neutral-600">
                  <th className="p-1">Component</th>
                  <th className="p-1">Version</th>
                  <th className="p-1">License</th>
                  <th className="p-1">Source</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c, i) => (
                  <tr key={i} className="border-b dark:border-neutral-700 align-top">
                    <td className="p-1 break-all">{c.name}</td>
                    <td className="p-1 whitespace-nowrap">{c.version}</td>
                    <td className="p-1 break-words">{c.license}</td>
                    <td className="p-1 whitespace-nowrap">{c.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {credits ? `${shown.length} of ${credits.length} components` : "…"}
        </p>
        <div className="flex gap-2">
          <button className="border rounded px-2 py-1" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
