import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type HistoryStats, type ModelInfo, type ModelListItem, type SaveSettingsResult } from "@/lib/api";
import { normalizeTheme } from "@/lib/theme";
import { confirmAsync } from "@/lib/confirm";
import { useFocusTrap } from "@/lib/useFocusTrap";
import CreditsModal from "@/components/CreditsModal";
import {
  loadStoredSkills,
  storeSkills,
  parseCustomSkill,
  serializeCustomSkill,
} from "@/lib/agent/custom";
import type { CustomSkill } from "@/lib/agent/types";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}

export default function SettingsModal({
  open,
  onClose,
  onSaved,
  onSkillsChanged,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (s: SaveSettingsResult) => void;
  onSkillsChanged?: () => void;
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
  const [models, setModels] = useState<ModelListItem[]>([]);
  const [activeModelId, setActiveModelId] = useState("qwen3-4b");
  const [modelBusyId, setModelBusyId] = useState<string | null>(null);
  const [modelProgress, setModelProgress] = useState<{ id: string; downloaded: number; total: number } | null>(null);
  const [histStats, setHistStats] = useState<HistoryStats | null>(null);
  const [pruning, setPruning] = useState(false);
  const [pruneMsg, setPruneMsg] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [showCredits, setShowCredits] = useState(false);
  const [updBusy, setUpdBusy] = useState(false);
  const [updMsg, setUpdMsg] = useState("");
  const [customSkills, setCustomSkills] = useState<CustomSkill[]>([]);
  const [skillDraft, setSkillDraft] = useState("");
  const [skillMsg, setSkillMsg] = useState("");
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
    setCustomSkills(loadStoredSkills());
    setSkillMsg("");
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
        setActiveModelId(s.active_model ?? "qwen3-4b");
        setNewPassphrase("");
      })
      .catch((e) => setError(String(e)));
    api.modelInfo().then(setModel).catch(() => setModel(null));
    api.listModels().then(setModels).catch(() => setModels([]));
    setPruneMsg("");
    api.historyStats().then(setHistStats).catch(() => setHistStats(null));
  }, [open]);

  // Live download progress for the AI-models list (Rust emits per file set).
  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | undefined;
    listen<{ id: string; downloaded: number; total: number }>("model:download-progress", (e) => {
      setModelProgress(e.payload);
    })
      .then((u) => {
        unlisten = u;
      })
      .catch(() => undefined);
    return () => unlisten?.();
  }, [open]);

  const refreshModels = async () => {
    try {
      setModels(await api.listModels());
    } catch {
      setModels([]);
    }
    api.modelInfo().then(setModel).catch(() => setModel(null));
  };

  const downloadModelById = async (m: ModelListItem) => {
    setModelBusyId(m.id);
    setModelProgress({ id: m.id, downloaded: m.part_bytes, total: m.size_bytes });
    setError("");
    try {
      await api.downloadModel(m.id);
      await refreshModels();
    } catch (e) {
      setError(String(e));
      await refreshModels();
    } finally {
      setModelBusyId(null);
      setModelProgress(null);
    }
  };

  const useModelById = async (m: ModelListItem) => {
    setModelBusyId(m.id);
    setError("");
    try {
      const r = await api.setActiveModel(m.id);
      setActiveModelId(m.id);
      onSaved(r);
      await refreshModels();
    } catch (e) {
      setError(String(e));
    } finally {
      setModelBusyId(null);
    }
  };

  const deleteModelById = async (m: ModelListItem) => {
    if (!(await confirmAsync(`Delete the downloaded model "${m.name}" (${formatBytes(m.size_bytes)})? You can re-download it any time.`))) return;
    setModelBusyId(m.id);
    setError("");
    try {
      await api.deleteModel(m.id);
      await refreshModels();
    } catch (e) {
      setError(String(e));
    } finally {
      setModelBusyId(null);
    }
  };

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
        active_model: activeModelId,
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
      <div ref={trapRef} className="wb-modal wb-modal-wide space-y-2" onClick={(e) => e.stopPropagation()}>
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
        <fieldset className="border rounded p-2 space-y-2 dark:border-neutral-600">
          <legend className="text-sm font-bold px-1">Local AI models</legend>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Vision models can look at canvas screenshots and attached images; text models cannot. Downloading switches
            nothing until you click Use. Switching restarts the local AI server.
          </p>
          {models.length === 0 && <p className="text-xs text-gray-500 dark:text-gray-400">Loading models…</p>}
          {models.map((m) => {
            const busy = modelBusyId === m.id;
            const prog = modelProgress && modelProgress.id === m.id ? modelProgress : null;
            const pct = prog && prog.total > 1 ? Math.min(100, Math.round((prog.downloaded / prog.total) * 100)) : null;
            return (
              <div key={m.id} className="border rounded p-2 space-y-1 dark:border-neutral-700">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-sm">{m.name}</span>
                  <span className="text-xs border rounded px-1">{m.vision ? "👁 Vision" : "Text only"}</span>
                  {m.active && <span className="text-xs border rounded px-1 bg-black text-white dark:bg-white dark:text-black">Active</span>}
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    {formatBytes(m.size_bytes)} — {m.downloaded ? "downloaded" : m.part_bytes > 0 ? `partial ${formatBytes(m.part_bytes)}` : "not downloaded"}
                  </span>
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400">{m.description}</p>
                {busy && prog && pct !== null && (
                  <p className="text-xs">
                    {pct >= 100 ? "Verifying…" : `Downloading… ${pct}% (${formatBytes(prog.downloaded)} / ${formatBytes(prog.total)})`}
                  </p>
                )}
                <div className="flex gap-1">
                  {!m.downloaded && (
                    <button
                      className="border rounded px-2 py-1 text-sm disabled:opacity-50"
                      disabled={busy}
                      onClick={() => void downloadModelById(m)}
                    >
                      {busy ? "Working…" : m.part_bytes > 0 ? "Resume download" : "Download"}
                    </button>
                  )}
                  {m.downloaded && !m.active && (
                    <button
                      className="border rounded px-2 py-1 text-sm disabled:opacity-50"
                      disabled={busy}
                      onClick={() => void useModelById(m)}
                    >
                      {busy ? "Working…" : "Use this model"}
                    </button>
                  )}
                  {m.downloaded && (
                    <button
                      className="border rounded px-2 py-1 text-sm disabled:opacity-50"
                      disabled={busy}
                      onClick={() => void deleteModelById(m)}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {model && (
            <p className="text-xs text-gray-500 dark:text-gray-400 break-all">
              Active file: {model.file} — {model.exists ? (model.verified ? "integrity verified" : "integrity check FAILED") : "not downloaded"} ({model.path})
            </p>
          )}
        </fieldset>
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
        <fieldset className="border rounded p-2 space-y-2 dark:border-neutral-600">
          <legend className="text-sm font-bold px-1">Custom AI skills</legend>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Add a skill as Markdown with front-matter (name, description, instructions, examples). Custom skills only use read/propose tools — they cannot run code or use the network. Stored locally and included in backups.
          </p>
          {customSkills.map((s) => (
            <div key={s.id} className="flex items-center gap-2 text-sm">
              <span className="flex-1 truncate">
                {s.name} <span className="opacity-60">({s.enabled ? "enabled" : "disabled"})</span>
              </span>
              <button
                className="border rounded px-2 py-0.5 text-xs"
                aria-pressed={s.enabled}
                onClick={() => {
                  const next = customSkills.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled, updatedAt: new Date().toISOString() } : x));
                  setCustomSkills(next);
                  storeSkills(next);
                  onSkillsChanged?.();
                }}
              >
                {s.enabled ? "Disable" : "Enable"}
              </button>
              <button
                className="border rounded px-2 py-0.5 text-xs"
                onClick={() => setSkillDraft(serializeCustomSkill(s))}
              >
                Edit
              </button>
              <button
                className="border rounded px-2 py-0.5 text-xs"
                title={`Export ${s.name} as .md`}
                onClick={async () => {
                  try {
                    const { save } = await import("@tauri-apps/plugin-dialog");
                    const { writeTextFile } = await import("@tauri-apps/plugin-fs");
                    const { downloadDir, join } = await import("@tauri-apps/api/path");
                    const dir = await downloadDir();
                    const suggested = await join(dir, `${s.id}.md`);
                    const path = await save({
                      defaultPath: suggested,
                      filters: [{ name: "Markdown", extensions: ["md"] }],
                    });
                    if (!path) { setSkillMsg("Export cancelled."); return; }
                    await writeTextFile(path, serializeCustomSkill(s));
                    setSkillMsg(`Exported ${s.name} to ${path}`);
                  } catch (e) {
                    setSkillMsg(`Export failed: ${String(e)}`);
                  }
                }}
              >
                Export
              </button>
              <button
                className="border border-red-400 text-red-600 rounded px-2 py-0.5 text-xs"
                onClick={async () => {
                  if (!(await confirmAsync(`Delete custom skill "${s.name}"?`))) return;
                  const next = customSkills.filter((x) => x.id !== s.id);
                  setCustomSkills(next);
                  storeSkills(next);
                  onSkillsChanged?.();
                }}
              >
                Delete
              </button>
            </div>
          ))}
          <textarea
            value={skillDraft}
            onChange={(e) => setSkillDraft(e.target.value)}
            rows={6}
            className="w-full border rounded px-2 py-1 font-mono text-xs dark:bg-neutral-800"
            placeholder={"---\nname: My Skill\ndescription: What it does\ninstructions: |\n  System guidance…\nexamples:\n  - example request\n---\n"}
            aria-label="Custom skill markdown (front-matter)"
          />
          <div className="flex gap-2">
            <button
              className="border rounded px-2 py-1 text-sm"
              onClick={() => {
                setSkillMsg("");
                try {
                  const parsed = parseCustomSkill(skillDraft);
                  const next = [...customSkills.filter((x) => x.id !== parsed.id), parsed];
                  setCustomSkills(next);
                  storeSkills(next);
                  setSkillDraft("");
                  setSkillMsg(`Saved "${parsed.name}".`);
                  onSkillsChanged?.();
                } catch (e) {
                  setSkillMsg(String(e));
                }
              }}
            >
              Add / update from text
            </button>
            <label className="border rounded px-2 py-1 text-sm cursor-pointer">
              Import .md file
              <input
                type="file"
                accept=".md,.markdown,text/markdown"
                className="hidden"
                aria-label="Import custom skill markdown file"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  try {
                    const parsed = parseCustomSkill(await f.text());
                    const next = [...customSkills.filter((x) => x.id !== parsed.id), parsed];
                    setCustomSkills(next);
                    storeSkills(next);
                    setSkillMsg(`Imported "${parsed.name}".`);
                    onSkillsChanged?.();
                  } catch (err) {
                    setSkillMsg(String(err));
                  }
                }}
              />
            </label>
          </div>
          {skillMsg && <p className="text-xs text-gray-500 dark:text-gray-400" role="status">{skillMsg}</p>}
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
