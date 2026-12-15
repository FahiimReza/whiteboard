import { useCallback, useEffect, useRef, useState } from "react";
import { api, type HistoryEntry } from "@/lib/api";
import { confirmAsync } from "@/lib/confirm";
import { useFocusTrap } from "@/lib/useFocusTrap";

const fmtTime = (secs: number) => new Date(secs * 1000).toLocaleString();

export default function HistoryModal({
  open,
  boardId,
  boardName,
  onClose,
  onRestored,
  onError,
  onBeforeSnapshot,
}: {
  open: boolean;
  boardId: number | null;
  boardName: string;
  onClose: () => void;
  onRestored: () => void;
  onError: (e: unknown) => void;
  onBeforeSnapshot?: () => Promise<void>;
}) {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, open);

  const refresh = useCallback(async () => {
    if (boardId == null) return;
    try {
      setEntries(await api.listHistory(boardId));
    } catch (e) {
      onError(e);
    }
  }, [boardId, onError]);

  useEffect(() => {
    if (!open) return;
    setMessage("");
    void refresh();
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose, refresh]);

  if (!open) return null;

  const snapshotNow = async () => {
    if (boardId == null) return;
    setBusy(true);
    try {
      await onBeforeSnapshot?.();
      const id = await api.createSnapshot(boardId, "manual");
      setMessage(id > 0 ? "Snapshot saved." : "Nothing changed since the last snapshot.");
      await refresh();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-label="Version history">
      <div ref={trapRef} className="wb-modal w-[30rem]" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold mb-1">Version history — {boardName}</div>
        <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
          Automatic snapshots are taken as you save (throttled, newest 50 kept). Restoring snapshots the current
          state first, so a restore is itself reversible.
        </p>
        <button className="border rounded px-2 py-1 text-sm mb-2 disabled:opacity-50" disabled={busy || boardId == null} onClick={() => void snapshotNow()}>
          📸 Snapshot now
        </button>
        {message && <div className="text-xs mb-2">{message}</div>}
        <div className="space-y-1 max-h-80 overflow-auto">
          {entries.length === 0 && <div className="text-sm text-gray-500 dark:text-gray-400">No snapshots yet — edit or save the board, or snapshot now.</div>}
          {entries.map((e) => (
            <div key={e.id} className="flex items-center gap-2 border rounded px-2 py-1 text-sm">
              <span className="flex-1 min-w-0">
                <span className="block truncate font-medium">{e.label}</span>
                <span className="block text-xs opacity-60">
                  {fmtTime(e.created_at)} · canvas {(e.canvas_bytes / 1024).toFixed(1)} KB · note {e.note_chars} chars
                </span>
              </span>
              <button
                className="border rounded px-2 py-0.5 text-xs shrink-0"
                disabled={busy}
                onClick={async () => {
                  if (!(await confirmAsync(`Restore the "${e.label}" snapshot from ${fmtTime(e.created_at)}? Current state will be snapshotted first.`))) return;
                  setBusy(true);
                  api
                    .restoreHistory(e.id)
                    .then(() => {
                      onRestored();
                      onClose();
                    })
                    .catch(onError)
                    .finally(() => setBusy(false));
                }}
              >
                Restore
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
