import { useEffect, useState } from "react";
import { api, type ModelInfo, type SaveSettingsResult } from "@/lib/api";
import { normalizeTheme } from "@/lib/theme";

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
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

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
  }, [open]);

  if (!open) return null;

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
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose} role="dialog" aria-modal="true" aria-label="Settings">
      <div className="wb-modal space-y-2" onClick={(e) => e.stopPropagation()}>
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
            Model: {model.file} — {model.exists ? "downloaded" : "not downloaded"} ({model.path})
          </p>
        )}
        <fieldset className="border rounded p-2 space-y-1 dark:border-neutral-600">
          <legend className="text-sm font-bold px-1">Database encryption</legend>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {encVerifier
              ? "Enabled: on clean exit the database file is encrypted with this passphrase and deleted; you will be prompted at next launch. While the app runs the DB is plaintext — a force-kill leaves it readable (see README)."
              : "Disabled: the database file is stored in plaintext. Enabling encrypts it on exit (PBKDF2-HMAC-SHA256, 100k iterations)."}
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
                disabled={encBusy}
                onClick={() => {
                  if (!confirm("Disable database encryption? The DB will be stored in plaintext from now on.")) return;
                  setEncBusy(true);
                  api
                    .disableEncryption()
                    .then((s) => {
                      setEncSalt(s.enc_salt ?? null);
                      setEncVerifier(s.enc_verifier ?? null);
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
        {error && <div className="text-sm text-red-600 break-words">{error}</div>}
        <div className="flex gap-2">
          <button className="bg-black text-white rounded px-2 py-1 disabled:opacity-50 dark:bg-white dark:text-black" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
          <button className="border rounded px-2 py-1" onClick={onClose} disabled={saving}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
