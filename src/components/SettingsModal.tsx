import { useEffect, useRef, useState } from "react";
import { api, type HistoryStats, type ModelInfo, type SaveSettingsResult } from "@/lib/api";
import { normalizeTheme } from "@/lib/theme";
import { confirmAsync } from "@/lib/confirm";
import { useFocusTrap } from "@/lib/useFocusTrap";
import CreditsModal from "@/components/CreditsModal";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export default function SettingsModal({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (s: SaveSettingsResult) => void;
}) {
  const [layers, setLayers] = useState(99);
  const [threads, setThreads] = useState(0);
  const [ctx, setCtx] = useState(8192);
  const [theme, setTheme] = useState("system");
  const [dataDir, setDataDir] = useState("");
  const [encSalt, setEncSalt] = useState<string | null>(null);
  const [encVerifier, setEncVerifier] = useState<string | null>(null);
  const [newPassphrase, setNewPassphrase] = useState("");
  const [encBusy, setEncBusy] = useState(false);
  const [model, setModel] = useState<ModelInfo | null>(null);
  const [histStats, setHistStats] = useState<HistoryStats | null>(null);
  const [pruning, setPruning] = useState(false);
  const [pruneMsg, setPruneMsg] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [showCredits, setShowCredits] = useState(false);
  const [updBusy, setUpdBusy] = useState(false);
  const [updMsg, setUpdMsg] = useState("");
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

  useEffect(() => {
    if (!open) return;
    setError("");
    api
      .getSettings()
      .then((s) => {
        setLayers(s.ngl);
        setThreads(s.threads);
        setCtx(s.ctx);
        setTheme(normalizeTheme(s.theme));
        setDataDir(s.data_dir ?? "");
        setEncSalt(s.enc_salt ?? null);
        setEncVerifier(s.enc_verifier ?? null);
        setNewPassphrase("");
      })
      .catch((e) => setError(String(e)));
    api.modelInfo().then(setModel).catch(() => setModel(null));
    setPruneMsg("");
    api.historyStats().then(setHistStats).catch(() => setHistStats(null));
  }, [open]);

  if (!open) return null;

  // Updater UI is compiled in only when VITE_ENABLE_UPDATER=true at build
  // time (docs/UPDATER.md); default builds show no update surface.
  const UPDATER_UI = import.meta.env.VITE_ENABLE_UPDATER === "true";
  const checkForUpdates = async () => {
    setUpdBusy(true);
    setUpdMsg("");
    setError("");
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check();
      if (!update) {
        setUpdMsg("You're up to date.");
        return;
      }
      setUpdMsg(`Updating to ${update.version}…`);
      await update.downloadAndInstall();
      setUpdMsg(`Version ${update.version} downloaded and installed — please restart the app.`);
    } catch (e) {
      setError(`Update check failed: ${String(e)}`);
    } finally {
      setUpdBusy(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const saved = await api.saveSettings({
        ngl: layers,
        threads,
        ctx,
        theme,
        data_dir: dataDir.trim() ? dataDir.trim() : null,
        enc_salt: encSalt,
        enc_verifier: encVerifier,
      });
      onSaved(saved);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-label="Settings">
      <div ref={trapRef} className="wb-modal space-y-2" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold">Settings</div>
        <label className="block">
          GPU layers (ngl, 99 = all){" "}
          <input type="number" min={0} max={999} value={layers} onChange={(e) => setLayers(+e.target.value)} className="border w-full rounded px-1" />
        </label>
        <label className="block">
          Threads (0 = auto){" "}
          <input type="number" min={0} max={64} value={threads} onChange={(e) => setThreads(+e.target.value)} className="border w-full rounded px-1" />
        </label>
        <label className="block">
          Context size{" "}
          <input type="number" min={512} max={131072} step={512} value={ctx} onChange={(e) => setCtx(+e.target.value)} className="border w-full rounded px-1" />
        </label>
        <label className="block">
          Theme{" "}
          <select value={theme} onChange={(e) => setTheme(e.target.value)} className="border w-full rounded px-1 py-1" aria-label="Theme">
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="system">System</option>
          </select>
        </label>
        <label className="block">
          Data folder (blank = default){" "}
          <input
            type="text"
            value={dataDir}
            onChange={(e) => setDataDir(e.target.value)}
            placeholder="C:\\Users\\you\\whiteboard-data"
            className="border w-full rounded px-1 font-mono text-xs"
          />
        </label>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Saving restarts the local AI server. Changing the data folder takes effect on next launch and starts
          with an empty database there — export a backup first if you need your boards in the new folder.
        </p>
        {model && (
          <p className="text-xs text-gray-500 dark:text-gray-400 break-all">
            Model: {model.file} — {model.exists ? (model.verified ? "downloaded (integrity verified)" : "downloaded — integrity check FAILED") : "not downloaded"} ({model.path})
          </p>
        )}
        <fieldset className="border rounded p-2 space-y-1 dark:border-neutral-600">
          <legend className="text-sm font-bold px-1">Database encryption</legend>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {encVerifier
              ? "Enabled — basic protection. Your database is stored encrypted on disk (PBKDF2-HMAC-SHA256, 100k iterations) and is decrypted only in memory while the app runs: no readable copy is written to disk, even if the app crashes. Changes are re-encrypted at least every 30 seconds and on exit, so a crash can lose up to ~30 seconds of edits. Disabling encryption requires entering the current passphrase. WARNING: if you lose or forget this passphrase, the database cannot be recovered — export a backup (ZIP) first so you always have a way back."
              : "Disabled: the database file is stored in plaintext. Enabling gives basic protection only: the DB is encrypted on disk (PBKDF2-HMAC-SHA256, 100k iterations) and held only in memory while running. WARNING: a lost passphrase cannot be recovered — export a backup first."}
          </p>
          <div className="flex gap-1">
            <input
              type="password"
              className="border rounded flex-1 px-1 min-w-0"
              value={newPassphrase}
              onChange={(e) => setNewPassphrase(e.target.value)}
              placeholder={encVerifier ? "New passphrase (min 8 chars)" : "Passphrase (min 8 chars)"}
              aria-label="New encryption passphrase"
            />
            <button
              className="border rounded px-2 py-1 text-sm disabled:opacity-50"
              disabled={encBusy || newPassphrase.length < 8}
              onClick={() => {
                setEncBusy(true);
                setError("");
                api
                  .setEncryption(newPassphrase)
                  .then((s) => {
                    setEncSalt(s.enc_salt ?? null);
                    setEncVerifier(s.enc_verifier ?? null);
                    setNewPassphrase("");
                  })
                  .catch((e) => setError(String(e)))
                  .finally(() => setEncBusy(false));
              }}
            >
              {encVerifier ? "Change" : "Enable"}
            </button>
            {encVerifier && (
              <button
                className="border border-red-400 text-red-600 rounded px-2 py-1 text-sm disabled:opacity-50"
                disabled={encBusy || newPassphrase.length === 0}
                title="Enter your current passphrase in the field, then click Disable"
                onClick={async () => {
                  if (!(await confirmAsync("Disable database encryption? The DB will be stored in plaintext from now on. You must enter your current passphrase (in the field above) to confirm."))) return;
                  setEncBusy(true);
                  api
                    .disableEncryption(newPassphrase)
                    .then((s) => {
                      setEncSalt(s.enc_salt ?? null);
                      setEncVerifier(s.enc_verifier ?? null);
                      setNewPassphrase("");
                    })
                    .catch((e) => setError(String(e)))
                    .finally(() => setEncBusy(false));
                }}
              >
                Disable
              </button>
            )}
          </div>
        </fieldset>
        <fieldset className="border rounded p-2 space-y-1 dark:border-neutral-600">
          <legend className="text-sm font-bold px-1">Version history</legend>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Snapshots are stored compressed, keeping the newest 50 per board and at most 8 MB per board.
          </p>
          <div className="flex items-center gap-2">
            <span className="text-sm">
              {histStats
                ? `${histStats.snapshots} snapshots using ${formatBytes(histStats.total_bytes)}`
                : "History size unavailable"}
            </span>
            <button
              className="border rounded px-2 py-1 text-sm disabled:opacity-50"
              disabled={pruning || !histStats || histStats.snapshots === 0}
              onClick={() => {
                setPruning(true);
                setPruneMsg("");
                setError("");
                api
                  .pruneHistory()
                  .then(async (r) => {
                    setHistStats(await api.historyStats());
                    setPruneMsg(
                      r.deleted > 0
                        ? `Pruned ${r.deleted} snapshots, freed ${formatBytes(r.freed_bytes)}.`
                        : "Nothing to prune — history is within limits."
                    );
                  })
                  .catch((e) => setError(String(e)))
                  .finally(() => setPruning(false));
              }}
            >
              {pruning ? "Pruning…" : "Prune history"}
            </button>
          </div>
          {pruneMsg && <p className="text-xs text-gray-500 dark:text-gray-400">{pruneMsg}</p>}
        </fieldset>
        {error && <div className="text-sm text-red-600 break-words">{error}</div>}
        <div className="flex gap-2">
          <button className="bg-black text-white rounded px-2 py-1 disabled:opacity-50 dark:bg-white dark:text-black" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
          <button className="border rounded px-2 py-1" onClick={onClose} disabled={saving}>
            Close
          </button>
          <button className="border rounded px-2 py-1" onClick={() => setShowCredits(true)}>
            Credits &amp; licenses
          </button>
          {UPDATER_UI && (
            <button className="border rounded px-2 py-1 disabled:opacity-50" onClick={() => void checkForUpdates()} disabled={updBusy}>
              {updBusy ? "Checking…" : "Check for updates"}
            </button>
          )}
        </div>
        {updMsg && <div className="text-sm text-gray-500 dark:text-gray-400">{updMsg}</div>}
      </div>
    </div>
    <CreditsModal open={showCredits} onClose={() => setShowCredits(false)} />
    </>
  );
}
