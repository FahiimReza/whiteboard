import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { openPath } from "@tauri-apps/plugin-opener";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { api, type HardwareSnapshot, type HfRepo, type ModelListItem, type ModelSettings, type SaveSettingsResult } from "@/lib/api";
import { confirmAsync } from "@/lib/confirm";
import { classifyHfFiles, formatBytes, packConsentText, type ClassifiedFile } from "@/lib/hfPack";

type Progress = { id: string; downloaded: number; total: number; speed_bps?: number; eta_secs?: number };

const BONSAI_25_PRESETS: { label: string; settings: ModelSettings }[] = [
  {
    label: "Thinking preset",
    settings: { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1.5, thinking: "on", reasoning_budget: 8192 },
  },
  {
    label: "Instruct preset",
    settings: { temperature: 0.7, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 1.5, thinking: "off" },
  },
];

function numOrNull(v: string): number | null {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export default function ModelManager({
  onError,
  onSwitched,
}: {
  onError?: (msg: string) => void;
  onSwitched?: (r: SaveSettingsResult) => void;
}) {
  const [models, setModels] = useState<ModelListItem[]>([]);
  const [hardware, setHardware] = useState<HardwareSnapshot | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [coherenceBusy, setCoherenceBusy] = useState(false);

  // HF browser state
  const [hfQuery, setHfQuery] = useState("");
  const [hfHits, setHfHits] = useState<{ id: string; gated: boolean }[]>([]);
  const [repoId, setRepoId] = useState("");
  const [repo, setRepo] = useState<HfRepo | null>(null);
  const [hfBusy, setHfBusy] = useState(false);
  const [packBusy, setPackBusy] = useState(false);
  const [selModel, setSelModel] = useState<string | null>(null);
  const [selMmproj, setSelMmproj] = useState<string | null>(null);
  const [packName, setPackName] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [hasToken, setHasToken] = useState(false);

  const fail = (e: unknown) => {
    const s = String(e);
    setError(s);
    onError?.(s);
  };

  const refresh = async () => {
    try {
      setModels(await api.listModels());
    } catch (e) {
      fail(e);
    }
  };

  useEffect(() => {
    void refresh();
    api.getHardware().then(setHardware).catch(() => setHardware(null));
    api.hasHfToken().then(setHasToken).catch(() => setHasToken(false));
    let unlisten: (() => void) | undefined;
    listen<Progress>("model:download-progress", (e) => {
      if (e.payload.total === 1 && e.payload.downloaded === 1) {
        setProgress(null);
        setPackBusy(false);
        void refresh();
        return;
      }
      if (e.payload.total > 1) {
        setProgress(e.payload);
        setPackBusy(true);
      }
    })
      .then((u) => (unlisten = u))
      .catch(() => undefined);
    return () => unlisten?.();
  }, []);

  const active = models.find((m) => m.active);

  const downloadCatalog = async (m: ModelListItem) => {
    setBusyId(m.id);
    setError("");
    setMsg("");
    setProgress({ id: m.id, downloaded: m.part_bytes, total: m.size_bytes });
    try {
      await api.downloadModel(m.id);
      setMsg(`Downloaded ${m.name}.`);
      await refresh();
    } catch (e) {
      fail(e);
      await refresh();
    } finally {
      setBusyId(null);
      setProgress(null);
    }
  };

  const resumeHf = async (m: ModelListItem) => {
    if (!m.source_repo) {
      fail("This entry has no source repository recorded; download it from the Hugging Face section below.");
      return;
    }
    setBusyId(m.id);
    setError("");
    try {
      const r = await api.hfRepoFiles(m.source_repo);
      const byName = new Map(r.files.map((f) => [f.name, f]));
      const files = m.files.map((f) => {
        const hf = byName.get(f.name);
        return { name: f.name, size: hf?.size ?? f.size, sha256: hf?.sha256 ?? null };
      });
      setProgress({ id: m.id, downloaded: m.part_bytes, total: m.size_bytes });
      await api.hfDownloadPack({ repo: m.source_repo, name: m.name, license: m.license, files });
      setMsg(`Downloaded ${m.name}.`);
      await refresh();
    } catch (e) {
      fail(e);
      await refresh();
    } finally {
      setBusyId(null);
      setProgress(null);
    }
  };

  const switchTo = async (m: ModelListItem) => {
    setBusyId(m.id);
    setError("");
    setMsg("");
    try {
      const r = await api.setActiveModel(m.id);
      onSwitched?.(r);
      setMsg(`Now using ${m.name}.`);
      await refresh();
    } catch (e) {
      fail(e);
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const deleteEntry = async (m: ModelListItem) => {
    if (!(await confirmAsync(`Delete "${m.name}" (${formatBytes(m.size_bytes)})? ${m.source_type === "catalog" ? "You can re-download it any time." : "This removes the files and the library entry."}`))) return;
    setBusyId(m.id);
    setError("");
    try {
      await api.deleteModel(m.id);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusyId(null);
    }
  };

  const saveName = async (m: ModelListItem) => {
    try {
      await api.renameModel(m.id, nameDraft);
      setEditingName(null);
      await refresh();
    } catch (e) {
      fail(e);
    }
  };

  const saveSettings = async (m: ModelListItem, s: ModelSettings) => {
    setBusyId(m.id);
    setError("");
    try {
      await api.updateModelSettings(m.id, s);
      setMsg(m.active ? `${m.name} settings saved — sidecar restarted.` : `${m.name} settings saved (apply on next switch).`);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusyId(null);
    }
  };

  const runCoherence = async () => {
    setCoherenceBusy(true);
    setError("");
    setMsg("");
    try {
      const r = await api.runCoherenceTest();
      setMsg(`Coherence test: ${r.status} — ${r.detail}`);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setCoherenceBusy(false);
    }
  };

  const loadRepo = async (id: string) => {
    const repoTrim = id.trim();
    if (!repoTrim) return;
    setHfBusy(true);
    setError("");
    try {
      const r = await api.hfRepoFiles(repoTrim);
      setRepo(r);
      setRepoId(r.id);
      const cls = classifyHfFiles(r.files);
      setSelModel(cls.models.find((m) => m.recommended)?.name ?? null);
      setSelMmproj(cls.mmprojs.find((m) => m.recommended)?.name ?? null);
      setPackName(r.id.split("/").pop() ?? r.id);
    } catch (e) {
      fail(e);
      setRepo(null);
    } finally {
      setHfBusy(false);
    }
  };

  const searchHf = async () => {
    setHfBusy(true);
    setError("");
    try {
      const hits = await api.hfSearch(hfQuery);
      setHfHits(hits);
    } catch (e) {
      fail(e);
    } finally {
      setHfBusy(false);
    }
  };

  const downloadPack = async () => {
    if (!repo) return;
    const cls = classifyHfFiles(repo.files);
    const chosen: ClassifiedFile[] = [];
    const modelFile = cls.models.find((m) => m.name === selModel);
    const mmFile = cls.mmprojs.find((m) => m.name === selMmproj);
    if (modelFile) chosen.push(modelFile);
    if (mmFile) chosen.push(mmFile);
    if (!chosen.length) {
      fail("Pick a model file first.");
      return;
    }
    const consent = packConsentText(repo.id, repo.license, repo.gated, chosen);
    if (!(await confirmAsync(`${consent}\n\nDownload now? (Confirm to start)`))) return;
    setPackBusy(true);
    setError("");
    setMsg("");
    try {
      const id = await api.hfDownloadPack({
        repo: repo.id,
        name: packName.trim() || repo.id,
        license: repo.license ?? null,
        files: chosen.map((f) => ({ name: f.name, size: f.size, sha256: f.sha256 })),
      });
      setMsg(`Downloaded and registered as "${id}". Use “Use this model” in the library to switch (the switch is transactional: your current model keeps working if the new one fails to start).`);
      await refresh();
    } catch (e) {
      fail(e);
      await refresh();
    } finally {
      setPackBusy(false);
      setProgress(null);
    }
  };

  const cancelPack = async () => {
    try {
      await api.cancelDownload();
    } catch {
      // best effort
    }
  };

  const importLocal = async () => {
    setError("");
    setMsg("");
    const picked = await pickFile({
      multiple: false,
      title: "Import a GGUF model file",
      filters: [{ name: "GGUF model", extensions: ["gguf"] }],
    }).catch(() => null);
    if (!picked || typeof picked !== "string") return;
    let mmproj: string | null = null;
    if (await confirmAsync("Also pick a vision projector (mmproj) file for this model? (Confirm = pick file, Cancel = model only)")) {
      const mm = await pickFile({
        multiple: false,
        title: "Import the mmproj projector file",
        filters: [{ name: "GGUF projector", extensions: ["gguf"] }],
      }).catch(() => null);
      if (typeof mm === "string") mmproj = mm;
    }
    setBusyId("import");
    try {
      const id = await api.importLocalModel(picked, mmproj);
      setMsg(`Imported as "${id}". Use “Use this model” to switch to it.`);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusyId(null);
    }
  };

  const saveToken = async () => {
    try {
      await api.setHfToken(tokenDraft);
      setTokenDraft("");
      setHasToken(await api.hasHfToken());
      setMsg("Hugging Face token saved to the OS credential store.");
    } catch (e) {
      fail(e);
    }
  };

  const clearToken = async () => {
    try {
      await api.clearHfToken();
      setHasToken(await api.hasHfToken());
      setMsg("Hugging Face token removed.");
    } catch (e) {
      fail(e);
    }
  };

  const classified = repo ? classifyHfFiles(repo.files) : null;

  return (
    <div className="space-y-3">
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Vision models can look at canvas screenshots and attached images; text models cannot. Downloading switches
        nothing until you click <b>Use this model</b> — switching is transactional: the new model must start
        successfully before your current one stops. Deleting the active model is refused (switch first).
      </p>
      {hardware && (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          This machine: {formatBytes(hardware.ram_bytes)} RAM ({formatBytes(hardware.ram_free_bytes)} free),{" "}
          {hardware.logical_cores} logical cores
          {hardware.gpu_name ? `, ${hardware.gpu_name}${hardware.gpu_vram_bytes ? ` (${formatBytes(hardware.gpu_vram_bytes)} VRAM)` : ""}` : ", no discrete GPU detected"}.
        </p>
      )}
      {error && <div className="text-xs text-rose-600 dark:text-rose-300 break-words" role="alert">{error}</div>}
      {msg && <div className="text-xs text-emerald-700 dark:text-emerald-300 break-words">{msg}</div>}

      <div className="space-y-2">
        {models.map((m) => {
          const busy = busyId === m.id;
          const prog = progress && progress.id === m.id ? progress : null;
          const pct = prog && prog.total > 1 ? Math.min(100, Math.round((prog.downloaded / prog.total) * 100)) : null;
          const expanded = expandedId === m.id;
          return (
            <div key={m.id} className={`border rounded p-2 space-y-1 dark:border-neutral-600 ${m.active ? "border-blue-400 dark:border-blue-500" : ""}`}>
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div className="min-w-0">
                  {editingName === m.id ? (
                    <span className="inline-flex gap-1 items-center">
                      <input value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} className="border rounded px-1 text-sm" aria-label="Model name" />
                      <button className="border rounded px-2 py-0.5 text-xs" onClick={() => void saveName(m)}>Save name</button>
                      <button className="border rounded px-2 py-0.5 text-xs" onClick={() => setEditingName(null)}>Cancel</button>
                    </span>
                  ) : (
                    <span className="font-semibold text-sm">
                      {m.name}{" "}
                      {m.active && <span className="text-[10px] font-bold text-blue-600 dark:text-blue-300 border border-blue-400 rounded px-1 py-px align-middle">ACTIVE</span>}
                    </span>
                  )}
                  <div className="text-xs text-gray-500 dark:text-gray-400">
                    {formatBytes(m.size_bytes)}
                    {m.quant ? ` · ${m.quant}` : ""}
                    {m.ctx ? ` · ${m.ctx.toLocaleString()} ctx` : ""}
                    {m.vision ? " · vision" : " · text"}
                    {m.reasoning ? " · reasoning" : ""}
                    {m.license ? ` · ${m.license}` : ""}
                    {` · source: ${m.source_type}${m.source_repo ? ` (${m.source_repo})` : ""}`}
                    {` · disk: ${formatBytes(m.disk_bytes)}`}
                    {m.last_used ? ` · last used ${m.last_used}` : ""}
                  </div>
                  <div className="text-xs text-gray-500 dark:text-gray-400">
                    {m.downloaded ? "downloaded" : m.part_bytes > 0 ? `partial ${formatBytes(m.part_bytes)} saved — resume continues` : "not downloaded"}
                    {m.compat === false && m.compat_reason ? <span className="text-rose-600 dark:text-rose-300"> · INCOMPATIBLE: {m.compat_reason}</span> : ""}
                  </div>
                  {m.last_test && (
                    <div className={`text-xs ${m.last_test.status === "ok" ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}`} title={m.last_test.detail}>
                      Coherence: {m.last_test.status} ({m.last_test.at})
                    </div>
                  )}
                </div>
                <div className="flex gap-1 flex-wrap shrink-0">
                  {!m.downloaded && m.source_type === "catalog" && (
                    <button className="border rounded px-2 py-1 text-sm disabled:opacity-50" disabled={busy} onClick={() => void downloadCatalog(m)}>
                      {busy ? "Working…" : m.part_bytes > 0 ? "Resume download" : "Download"}
                    </button>
                  )}
                  {!m.downloaded && m.source_type === "hf" && m.source_repo && (
                    <button className="border rounded px-2 py-1 text-sm disabled:opacity-50" disabled={busy} onClick={() => void resumeHf(m)}>
                      {busy ? "Working…" : m.part_bytes > 0 ? "Resume download" : "Download"}
                    </button>
                  )}
                  {m.downloaded && !m.active && (
                    <button className="border rounded px-2 py-1 text-sm disabled:opacity-50" disabled={busy} onClick={() => void switchTo(m)}>
                      {busy ? "Starting…" : "Use this model"}
                    </button>
                  )}
                  {m.active && (
                    <button className="border rounded px-2 py-1 text-sm disabled:opacity-50" disabled={coherenceBusy} onClick={() => void runCoherence()} title="Factual + strict-JSON (+ vision) probes against the running model">
                      {coherenceBusy ? "Testing…" : "Run coherence test"}
                    </button>
                  )}
                  <button
                    className="border rounded px-2 py-1 text-sm disabled:opacity-50"
                    disabled={busy}
                    onClick={() => {
                      setExpandedId(expanded ? null : m.id);
                    }}
                  >
                    Settings
                  </button>
                  <button
                    className="border rounded px-2 py-1 text-sm disabled:opacity-50"
                    onClick={() => {
                      setEditingName(m.id);
                      setNameDraft(m.name);
                    }}
                  >
                    Rename
                  </button>
                  <button
                    className="border rounded px-2 py-1 text-sm disabled:opacity-50"
                    disabled={busy}
                    onClick={() => {
                      const dir = m.path.replace(/[\\/][^\\/]*$/, "");
                      void openPath(dir).catch((e) => fail(e));
                    }}
                  >
                    Reveal
                  </button>
                  <button
                    className="border rounded px-2 py-1 text-sm disabled:opacity-50"
                    disabled={busy || m.active}
                    title={m.active ? "Switch to another model first" : undefined}
                    onClick={() => void deleteEntry(m)}
                  >
                    Delete
                  </button>
                </div>
              </div>
              {prog && pct !== null && (
                <div className="text-xs text-gray-600 dark:text-gray-300">
                  {pct >= 100 ? "Verifying…" : `Downloading… ${pct}% (${formatBytes(prog.downloaded)} / ${formatBytes(prog.total)})`}
                  {prog.speed_bps ? ` · ${formatBytes(prog.speed_bps)}/s` : ""}
                  {prog.eta_secs ? ` · ~${Math.round(prog.eta_secs)}s left` : ""}
                </div>
              )}
              {expanded && <ModelSettingsForm model={m} busy={busy} onSave={(s) => void saveSettings(m, s)} onError={fail} />}
            </div>
          );
        })}
        {models.length === 0 && <p className="text-xs text-gray-500">No models in the library yet.</p>}
      </div>

      <div className="flex gap-1 flex-wrap items-center">
        <button className="border rounded px-2 py-1 text-sm disabled:opacity-50" disabled={busyId === "import"} onClick={() => void importLocal()}>
          {busyId === "import" ? "Importing…" : "Import local .gguf…"}
        </button>
        <span className="text-xs text-gray-500 dark:text-gray-400">copies the file into the models folder and checks compatibility first</span>
      </div>

      <div className="border-t dark:border-neutral-700 pt-2 space-y-2">
        <div className="font-semibold text-sm">Add from Hugging Face</div>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Runs inside the app (Rust), never from the web page. Files the bundled engine cannot load (fork-only
          PTQ/PQ quants, MTP drafts) are greyed out before you download anything. An optional access token
          (for gated repos, or higher rate limits) is stored in your OS credential store only.
        </p>
        <div className="flex gap-1 items-center flex-wrap">
          <input type="password" value={tokenDraft} onChange={(e) => setTokenDraft(e.target.value)} placeholder={hasToken ? "Token saved — paste to replace" : "hf_… access token (optional)"} className="border rounded px-1 text-sm flex-1 min-w-[180px]" aria-label="Hugging Face access token" />
          <button className="border rounded px-2 py-1 text-sm disabled:opacity-50" disabled={!tokenDraft.trim()} onClick={() => void saveToken()}>Save token</button>
          {hasToken && <button className="border rounded px-2 py-1 text-sm" onClick={() => void clearToken()}>Clear token</button>}
        </div>
        <div className="flex gap-1 items-center flex-wrap">
          <input value={hfQuery} onChange={(e) => setHfQuery(e.target.value)} placeholder="Search Hugging Face (e.g. bonsai gguf)" className="border rounded px-1 text-sm flex-1 min-w-[180px]" aria-label="Hugging Face search" onKeyDown={(e) => { if (e.key === "Enter") void searchHf(); }} />
          <button className="border rounded px-2 py-1 text-sm disabled:opacity-50" disabled={hfBusy} onClick={() => void searchHf()}>Search</button>
        </div>
        {hfHits.length > 0 && (
          <ul className="text-sm space-y-0.5 max-h-36 overflow-auto">
            {hfHits.map((h) => (
              <li key={h.id}>
                <button className="text-left hover:underline" onClick={() => void loadRepo(h.id)}>
                  {h.id} {h.gated ? <span className="text-amber-600">(gated)</span> : ""}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-1 items-center flex-wrap">
          <input value={repoId} onChange={(e) => setRepoId(e.target.value)} placeholder="owner/repo (e.g. prism-ml/Ternary-Bonsai-2.5-27B-GGUF)" className="border rounded px-1 text-sm flex-1 min-w-[220px]" aria-label="Hugging Face repository" onKeyDown={(e) => { if (e.key === "Enter") void loadRepo(repoId); }} />
          <button className="border rounded px-2 py-1 text-sm disabled:opacity-50" disabled={hfBusy || !repoId.trim()} onClick={() => void loadRepo(repoId)}>
            {hfBusy ? "Loading…" : "Load repo files"}
          </button>
        </div>
        {classified && repo && (
          <div className="space-y-1 text-sm">
            <div className="text-xs text-gray-500 dark:text-gray-400 break-all">
              {repo.id} · license: {repo.license ?? "not stated"}{repo.gated ? " · GATED (accept the license on HF; a token may be required)" : ""}
            </div>
            <div className="font-semibold text-xs">Model file</div>
            {classified.models.map((f) => (
              <label key={f.name} className={`flex items-center gap-2 ${f.incompatibleReason ? "opacity-50" : ""}`}>
                <input type="radio" name="hf-model" disabled={!!f.incompatibleReason} checked={selModel === f.name} onChange={() => setSelModel(f.name)} />
                <span className="break-all">{f.name} ({formatBytes(f.size)}){f.quant ? ` · ${f.quant}` : ""}{f.recommended ? " · recommended" : ""}</span>
                {f.incompatibleReason && <span className="text-xs text-rose-600 dark:text-rose-300">{f.incompatibleReason}</span>}
              </label>
            ))}
            {classified.mmprojs.length > 0 && (
              <>
                <div className="font-semibold text-xs">Vision projector (mmproj)</div>
                <label className="flex items-center gap-2">
                  <input type="radio" name="hf-mmproj" checked={selMmproj === null} onChange={() => setSelMmproj(null)} />
                  <span>None (text only)</span>
                </label>
                {classified.mmprojs.map((f) => (
                  <label key={f.name} className={`flex items-center gap-2 ${f.incompatibleReason ? "opacity-50" : ""}`}>
                    <input type="radio" name="hf-mmproj" disabled={!!f.incompatibleReason} checked={selMmproj === f.name} onChange={() => setSelMmproj(f.name)} />
                    <span className="break-all">{f.name} ({formatBytes(f.size)}){f.quant ? ` · ${f.quant}` : ""}{f.recommended ? " · recommended" : ""}</span>
                  </label>
                ))}
              </>
            )}
            <div className="flex gap-1 items-center flex-wrap pt-1">
              <span className="text-xs">Library name:</span>
              <input value={packName} onChange={(e) => setPackName(e.target.value)} className="border rounded px-1 text-sm" aria-label="Library name for the downloaded model" />
              <button className="border rounded px-2 py-1 text-sm disabled:opacity-50" disabled={packBusy || !selModel} onClick={() => void downloadPack()}>
                {packBusy ? "Downloading…" : "Download pack…"}
              </button>
              {packBusy && (
                <button className="border rounded px-2 py-1 text-sm" onClick={() => void cancelPack()}>Cancel download</button>
              )}
            </div>
            {packBusy && progress && (
              <div className="text-xs text-gray-600 dark:text-gray-300">
                {formatBytes(progress.downloaded)} / {formatBytes(progress.total)}
                {progress.speed_bps ? ` · ${formatBytes(progress.speed_bps)}/s` : ""}
                {progress.eta_secs ? ` · ~${Math.round(progress.eta_secs)}s left` : ""}
              </div>
            )}
          </div>
        )}
      </div>
      {active && <p className="text-xs text-gray-500 dark:text-gray-400">Active model: {active.name} ({active.id})</p>}
    </div>
  );
}

function ModelSettingsForm({
  model,
  busy,
  onSave,
  onError,
}: {
  model: ModelListItem;
  busy: boolean;
  onSave: (s: ModelSettings) => void;
  onError: (e: unknown) => void;
}) {
  const s0 = model.settings;
  const [ctx, setCtx] = useState(s0.ctx != null ? String(s0.ctx) : "");
  const [ngl, setNgl] = useState(s0.ngl != null ? String(s0.ngl) : "");
  const [threads, setThreads] = useState(s0.threads != null ? String(s0.threads) : "");
  const [flash, setFlash] = useState(s0.flash_attn ?? "");
  const [temperature, setTemperature] = useState(s0.temperature != null ? String(s0.temperature) : "");
  const [topP, setTopP] = useState(s0.top_p != null ? String(s0.top_p) : "");
  const [topK, setTopK] = useState(s0.top_k != null ? String(s0.top_k) : "");
  const [minP, setMinP] = useState(s0.min_p != null ? String(s0.min_p) : "");
  const [presence, setPresence] = useState(s0.presence_penalty != null ? String(s0.presence_penalty) : "");
  const [thinking, setThinking] = useState(s0.thinking ?? "");
  const [budget, setBudget] = useState(s0.reasoning_budget != null ? String(s0.reasoning_budget) : "");
  const [mmprojPath, setMmprojPath] = useState(s0.mmproj_path ?? "");
  const [note, setNote] = useState("");

  const applyMeasured = async () => {
    try {
      const r = await api.recommendedDefaults(model.id);
      setNgl(String(r.ngl));
      setCtx(String(r.ctx));
      setThreads(String(r.threads));
      setNote(r.note);
    } catch (e) {
      onError(e);
    }
  };

  const applyPreset = (p: ModelSettings) => {
    if (p.temperature != null) setTemperature(String(p.temperature));
    if (p.top_p != null) setTopP(String(p.top_p));
    if (p.top_k != null) setTopK(String(p.top_k));
    if (p.min_p != null) setMinP(String(p.min_p));
    if (p.presence_penalty != null) setPresence(String(p.presence_penalty));
    if (p.thinking != null) setThinking(p.thinking);
    if (p.reasoning_budget != null) setBudget(String(p.reasoning_budget));
    setNote("Preset loaded — click Save to store it for this model.");
  };

  const save = () => {
    onSave({
      ctx: numOrNull(ctx),
      ngl: numOrNull(ngl),
      threads: numOrNull(threads),
      flash_attn: flash.trim() ? flash : null,
      temperature: numOrNull(temperature),
      top_p: numOrNull(topP),
      top_k: numOrNull(topK),
      min_p: numOrNull(minP),
      presence_penalty: numOrNull(presence),
      thinking: thinking.trim() ? thinking : null,
      reasoning_budget: numOrNull(budget),
      mmproj_path: mmprojPath.trim() ? mmprojPath.trim() : null,
    });
  };

  const field = (label: string, input: React.ReactNode) => (
    <label className="block text-xs">
      {label} {input}
    </label>
  );
  const num = (v: string, set: (s: string) => void, step?: string) => (
    <input type="number" step={step} value={v} onChange={(e) => set(e.target.value)} className="border rounded px-1 w-full text-sm" />
  );

  return (
    <div className="border-t dark:border-neutral-700 pt-2 space-y-2">
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Per-model settings override the global Settings on the next load. Blank = inherit global/engine default.
        Sampling values are sent as server defaults; per-request values still win during chat.
      </p>
      {model.id === "bonsai-25-27b" && (
        <div className="flex gap-1 flex-wrap items-center">
          <span className="text-xs">Bonsai 2.5 presets:</span>
          {BONSAI_25_PRESETS.map((p) => (
            <button key={p.label} className="border rounded px-2 py-0.5 text-xs" onClick={() => applyPreset(p.settings)}>{p.label}</button>
          ))}
        </div>
      )}
      <div className="flex gap-1 flex-wrap items-center">
        <button className="border rounded px-2 py-0.5 text-xs" onClick={() => void applyMeasured()}>Use measured defaults for this machine</button>
        {note && <span className="text-xs text-gray-500 dark:text-gray-400">{note}</span>}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {field("Context (ctx)", num(ctx, setCtx))}
        {field("GPU layers (ngl)", num(ngl, setNgl))}
        {field("Threads (0=auto inheritance)", num(threads, setThreads))}
        {field("Flash attention", (
          <select value={flash} onChange={(e) => setFlash(e.target.value)} className="border rounded px-1 w-full text-sm" aria-label="Flash attention">
            <option value="">engine default</option>
            <option value="on">on</option>
            <option value="off">off</option>
            <option value="auto">auto</option>
          </select>
        ))}
        {field("Temperature", num(temperature, setTemperature, "0.1"))}
        {field("Top-p", num(topP, setTopP, "0.05"))}
        {field("Top-k", num(topK, setTopK))}
        {field("Min-p", num(minP, setMinP, "0.01"))}
        {field("Presence penalty", num(presence, setPresence, "0.1"))}
        {field("Thinking", (
          <select value={thinking} onChange={(e) => setThinking(e.target.value)} className="border rounded px-1 w-full text-sm" aria-label="Thinking">
            <option value="">engine default</option>
            <option value="on">on</option>
            <option value="off">off</option>
            <option value="auto">auto</option>
          </select>
        ))}
        {field("Reasoning budget (tokens, -1 = unlimited)", num(budget, setBudget))}
      </div>
      {field("Custom mmproj path (blank = registered file)", <input type="text" value={mmprojPath} onChange={(e) => setMmprojPath(e.target.value)} className="border rounded px-1 w-full text-sm" placeholder="file name in models/ or absolute path" />)}
      <button className="border rounded px-2 py-1 text-sm disabled:opacity-50" disabled={busy} onClick={save}>
        {busy ? "Saving…" : "Save model settings"}
      </button>
    </div>
  );
}
