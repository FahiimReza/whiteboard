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

  const dot =
    s.state === "ready" ? "bg-emerald-500" : s.state === "missing-model" ? "bg-blue-500" : s.state === "error" ? "bg-rose-500" : "bg-amber-500";
  return (
    <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 max-w-[80%] px-2.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#161920]/95 backdrop-blur-md border border-slate-200/90 dark:border-[#272d38] shadow-sm text-xs font-medium text-slate-700 dark:text-slate-200" title={s.message ?? undefined}>
      <span className={`w-2 h-2 rounded-full shrink-0 ${dot}`} aria-hidden="true" />
      <span className="truncate">
        AI: {LABELS[s.state] ?? s.state}
        {s.tokens_per_sec ? ` ${s.tokens_per_sec.toFixed(1)} tok/s` : ""}
        {s.message && s.state !== "ready" ? ` — ${s.message}` : ""}
      </span>
      <button
        className="inline-flex items-center rounded-md px-1.5 py-0.5 shrink-0 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-[#2b313d] bg-slate-50 dark:bg-[#1c2028] hover:bg-slate-100 dark:hover:bg-[#232933] transition-colors cursor-pointer disabled:opacity-50"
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
