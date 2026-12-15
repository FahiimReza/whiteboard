import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "@/lib/api";

type Progress = { downloaded: number; total: number };

const MB = (n: number) => `${(n / 1_000_000).toFixed(1)} MB`;

export default function ModelDownload() {
  const [state, setState] = useState<"checking" | "missing" | "corrupt" | "downloading" | "done" | "error">("checking");
  const [progress, setProgress] = useState<Progress>({ downloaded: 0, total: 0 });
  const [error, setError] = useState("");
  const [partBytes, setPartBytes] = useState(0);
  const [modelId, setModelId] = useState("qwen3-4b");
  const [modelFile, setModelFile] = useState("");

  useEffect(() => {
    let cancelled = false;
    const refresh = () =>
      api
        .modelInfo()
        .then((info) => {
          if (cancelled) return;
          setPartBytes(info.part_bytes);
          setModelId(info.id || "qwen3-4b");
          setModelFile(info.file || "");
          if (info.exists && info.verified) setState("done");
          else if (info.exists) setState((s) => (s === "downloading" ? s : "corrupt"));
          else setState((s) => (s === "downloading" || s === "error" ? s : "missing"));
        })
        .catch((e) => {
          if (!cancelled) {
            setState("error");
            setError(String(e));
          }
        });
    void refresh();
    let unlisten: (() => void) | undefined;
    listen<Progress>("model:download-progress", (e) => {
      if (cancelled) return;
      setProgress(e.payload);
      if (e.payload.total === 1 && e.payload.downloaded === 1) {
        // Backend emits this sentinel when the model is present; clear the
        // stale "not downloaded" card even if another component (the
        // onboarding dialog) drove the download.
        void refresh();
      } else if (e.payload.total > 1) {
        setState("downloading");
      }
    }).then((f) => (unlisten = f));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const download = async () => {
    setState("downloading");
    setError("");
    setProgress({ downloaded: partBytes, total: 0 });
    try {
      await api.downloadModel(modelId);
      setState("done");
    } catch (e) {
      setState("error");
      setError(String(e));
      // Refresh how much of a partial download is on disk for Resume.
      api
        .modelInfo()
        .then((info) => setPartBytes(info.part_bytes))
        .catch(() => {});
    }
  };

  if (state === "checking" || state === "done") return null;

  const pct = progress.total > 0 ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100)) : 0;

  return (
    <div className="border rounded p-2 space-y-2 text-sm">
      <div className="font-bold">Local AI model</div>
      {state === "missing" && partBytes === 0 && (
        <p className="text-xs text-gray-600">The active AI model ({modelFile || modelId}) is not downloaded yet. AI actions need it. Other models: Settings → Local AI models.</p>
      )}
      {state === "corrupt" && (
        <p className="text-xs text-red-600">
          The downloaded model failed its SHA-256 integrity check, so it won't be started. Re-download replaces it with a clean copy.
        </p>
      )}
      {state === "missing" && partBytes > 0 && (
        <p className="text-xs text-gray-600">
          A partial download ({MB(partBytes)}) is saved — Resume continues from there instead of starting over.
        </p>
      )}
      {(state === "downloading" || progress.total > 1) && (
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
        {state === "downloading"
          ? "Downloading…"
          : state === "corrupt"
            ? "Re-download model"
            : state === "error"
            ? partBytes > 0
              ? "Resume download"
              : "Retry download"
            : partBytes > 0
              ? "Resume download"
              : "Download model"}
      </button>
    </div>
  );
}
