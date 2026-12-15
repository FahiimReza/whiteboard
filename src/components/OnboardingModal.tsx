import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "@/lib/api";
import { useFocusTrap } from "@/lib/useFocusTrap";

/**
 * First-run onboarding (#28): explains the one-time model download.
 * Shown once (localStorage flag); skippable — the whiteboard works
 * without the model and the sidebar card can download it later.
 */
export default function OnboardingModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [progress, setProgress] = useState<{ downloaded: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, open);

  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | undefined;
    listen<{ downloaded: number; total: number }>("model:download-progress", (e) => setProgress(e.payload)).then(
      (f) => (unlisten = f),
    );
    return () => unlisten?.();
  }, [open]);

  useEffect(() => {
    if (!open || busy) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, busy, onClose]);

  if (!open) return null;

  const pct = progress && progress.total > 0 ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100)) : 0;

  const download = async () => {
    setBusy(true);
    setError("");
    try {
      // Default first-run model: Bonsai 2 4B Vision (sees images/canvas).
      // Other models (incl. the original Qwen3-4B text model) are in
      // Settings → Local AI models.
      const s = await api.getSettings().catch(() => null);
      const id = s?.active_model ?? "bonsai-2-4b";
      await api.downloadModel(id);
      if (s?.active_model !== id) await api.setActiveModel(id).catch(() => undefined);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" role="dialog" aria-modal="true" aria-label="Welcome — local AI setup">
      <div ref={trapRef} className="wb-modal w-[30rem]">
        <div className="font-bold text-lg mb-2">Welcome 👋</div>
        <div className="text-sm space-y-2 mb-3">
          <p>
            This whiteboard includes a <strong>fully local AI</strong> (a vision-language model running on your
            machine via llama.cpp — it can look at your canvas and images). Nothing you write leaves this computer
            after setup — no cloud, no telemetry.
          </p>
          <p>
            <strong>First run only:</strong> the model is downloaded once from Hugging Face (~1.6 GB), verified by
            SHA-256, and stored in your data folder. Downloading needs internet; using it afterwards does not.
            Other models can be downloaded or enabled later in Settings → Local AI models.
          </p>
          <p>
            You can skip this: boards, notes, search and export all work without the model. The AI actions
            (Ctrl+K) and “Ask your notes” become available once the model is present — download it any time from
            the sidebar.
          </p>
        </div>
        {progress && busy && (
          <div className="mb-2">
            <div className="h-2 bg-gray-200 dark:bg-neutral-700 rounded overflow-hidden">
              <div className="h-full bg-black dark:bg-white" style={{ width: `${pct}%` }} />
            </div>
            <div className="text-xs mt-1">{pct}%</div>
          </div>
        )}
        {error && <div className="text-sm text-red-600 mb-2 break-words">{error}</div>}
        <div className="flex gap-2">
          <button autoFocus className="bg-black text-white rounded px-3 py-1 disabled:opacity-50 dark:bg-white dark:text-black" onClick={() => void download()} disabled={busy}>
            {busy ? "Downloading…" : error ? "Retry download" : "Download vision model (~1.6 GB)"}
          </button>
          <button className="border rounded px-3 py-1" onClick={onClose} disabled={busy}>
            Skip for now
          </button>
        </div>
      </div>
    </div>
  );
}
