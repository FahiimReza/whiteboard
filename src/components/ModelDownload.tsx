import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "@/lib/api";

type Progress = { downloaded: number; total: number };

const MB = (n: number) => `${(n / 1_000_000).toFixed(1)} MB`;

export default function ModelDownload() {
  const [state, setState] = useState<"checking" | "missing" | "downloading" | "done" | "error">("checking");
  const [progress, setProgress] = useState<Progress>({ downloaded: 0, total: 0 });
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api
      .modelExists()
      .then((exists) => {
        if (!cancelled) setState(exists ? "done" : "missing");
      })
      .catch((e) => {
        if (!cancelled) {
          setState("error");
          setError(String(e));
        }
      });
    let unlisten: (() => void) | undefined;
    listen<Progress>("model:download-progress", (e) => setProgress(e.payload)).then((f) => (unlisten = f));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const download = async () => {
    setState("downloading");
    setError("");
    setProgress({ downloaded: 0, total: 0 });
    try {
      await api.downloadModel();
      setState("done");
    } catch (e) {
      setState("error");
      setError(String(e));
    }
  };

  if (state === "checking" || state === "done") return null;

  const pct = progress.total > 0 ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100)) : 0;

  return (
    <div className="border rounded p-2 space-y-2 text-sm">
      <div className="font-bold">Local AI model</div>
      {state === "missing" && <p className="text-xs text-gray-600">Qwen3-4B (Q4_K_M, ~2.5 GB) is not downloaded yet. AI actions need it.</p>}
      {state === "downloading" && (
        <div>
          <div className="h-2 bg-gray-200 rounded overflow-hidden">
            <div className="h-full bg-black" style={{ width: `${pct}%` }} />
          </div>
          <div className="text-xs text-gray-600 mt-1">
            {MB(progress.downloaded)}{progress.total > 0 ? ` / ${MB(progress.total)} (${pct}%)` : "…"}
          </div>
        </div>
      )}
      {error && <div className="text-xs text-red-600 break-words">{error}</div>}
      <button
        className="bg-black text-white rounded px-2 py-1 disabled:opacity-50"
        onClick={download}
        disabled={state === "downloading"}
      >
        {state === "downloading" ? "Downloading…" : state === "error" ? "Retry download" : "Download model"}
      </button>
    </div>
  );
}
