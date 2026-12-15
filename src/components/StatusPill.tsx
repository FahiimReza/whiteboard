import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";

type Status = { state: string; port: number; tokens_per_sec: number | null; message?: string | null };

const LABELS: Record<string, string> = {
  ready: "ready",
  loading: "loading…",
  error: "unavailable",
  "missing-model": "model not downloaded",
};

export default function StatusPill() {
  const [s, setS] = useState<Status>({ state: "loading", port: 0, tokens_per_sec: null });
  const [restarting, setRestarting] = useState(false);
  useEffect(() => {
    invoke<[number, string]>("llm_info").then(([port]) => setS((x) => ({ ...x, port }))).catch(() => {});
    let unlisten: (() => void) | undefined;
    listen<Status>("llm:status", (e) => setS(e.payload)).then((f) => (unlisten = f));
    return () => unlisten?.();
  }, []);

  const restart = async () => {
    setRestarting(true);
    try {
      await invoke("restart_llm");
    } catch (e) {
      setS((x) => ({ ...x, state: "error", message: String(e) }));
    } finally {
      setRestarting(false);
    }
  };

  const color =
    s.state === "ready" ? "bg-green-600" : s.state === "missing-model" ? "bg-blue-600" : s.state === "error" ? "bg-red-600" : "bg-yellow-600";
  return (
    <div className={`fixed bottom-2 right-2 ${color} text-white text-xs px-2 py-1 rounded z-40 flex items-center gap-2 max-w-[70vw]`} title={s.message ?? undefined}>
      <span className="truncate">
        AI: {LABELS[s.state] ?? s.state}
        {s.tokens_per_sec ? ` ${s.tokens_per_sec.toFixed(1)} tok/s` : ""}
        {s.message && s.state !== "ready" ? ` — ${s.message}` : ""}
      </span>
      <button
        className="border border-white/60 rounded px-1.5 py-0.5 shrink-0 disabled:opacity-50"
        onClick={() => void restart()}
        disabled={restarting}
        title="Restart the local AI server"
        aria-label="Restart AI server"
      >
        {restarting ? "…" : "↻ Restart"}
      </button>
    </div>
  );
}
