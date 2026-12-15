import { useEffect } from "react";
import { backlinksTo, missingLinks, outgoingLinks, type NoteMeta } from "@/lib/backlinks";
import type { BoardLinks } from "@/lib/api";

export default function BacklinksPanel({
  current,
  allNotes,
  links,
  onNavigate,
}: {
  current: NoteMeta | null;
  allNotes: NoteMeta[];
  links?: BoardLinks | null;
  onNavigate: (boardId: number) => void;
}) {
  useEffect(() => {
    // panel is presentational; navigation handled by App's selectBoard
  }, [current]);

  if (!current) return null;
  // v4: backend ID mapping is authoritative when loaded (rename-proof);
  // fall back to client-side name computation while it loads.
  const outIds = links ? links.out.filter((l) => l.target_id != null) : null;
  const missingNames = links
    ? links.out.filter((l) => l.target_id == null).map((l) => l.raw_name)
    : null;
  const backLinks = links ? links.incoming : null;
  const fallbackOut = outgoingLinks(current, allNotes);
  const missing = missingNames ?? missingLinks(current, allNotes);
  const back = backLinks ?? backlinksTo(current.name, allNotes);
  const hasOut = outIds ? outIds.length > 0 : fallbackOut.length > 0;

  return (
    <section aria-label="Backlinks" className="border-t pt-2 mt-1 text-xs space-y-2">
      <div>
        <div className="font-bold text-[11px] uppercase tracking-wide opacity-70">Links out</div>
        {!hasOut && missing.length === 0 && <div className="opacity-60">No [[links]] in this note.</div>}
        <div className="flex flex-wrap gap-1 mt-1">
          {links
            ? outIds!.map((l) => (
                <button
                  key={l.target_id}
                  className="border rounded px-1.5 py-0.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
                  onClick={() => onNavigate(l.target_id!)}
                >
                  [[{l.target_name ?? l.raw_name}]]
                </button>
              ))
            : fallbackOut.map((n) => (
                <button key={n.board_id} className="border rounded px-1.5 py-0.5 hover:bg-gray-100 dark:hover:bg-neutral-700" onClick={() => onNavigate(n.board_id)}>
                  [[{n.name}]]
                </button>
              ))}
          {missing.map((name) => (
            <span key={name} className="border border-dashed rounded px-1.5 py-0.5 opacity-60" title="No board with this name yet">
              [[{name}]] ?
            </span>
          ))}
        </div>
      </div>
      <div>
        <div className="font-bold text-[11px] uppercase tracking-wide opacity-70">Linked from ({back.length})</div>
        {back.length === 0 ? (
          <div className="opacity-60">No other note links here yet.</div>
        ) : (
          <div className="flex flex-col gap-0.5 mt-1">
            {back.map((n) => (
              <button key={n.board_id} className="text-left hover:underline truncate" onClick={() => onNavigate(n.board_id)}>
                ← {n.name}
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
