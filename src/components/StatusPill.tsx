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
  useEffect(() => {
    invoke<[number, string]>("llm_info").then(([port]) => setS((x) => ({ ...x, port }))).catch(() => {});
    let unlisten: (() => void) | undefined;
    listen<Status>("llm:status", (e) => setS(e.payload)).then((f) => (unlisten = f));
    return () => unlisten?.();
  }, []);
  const color =
    s.state === "ready" ? "bg-green-600" : s.state === "missing-model" ? "bg-blue-600" : s.state === "error" ? "bg-red-600" : "bg-yellow-600";
  return (
    <div className={`fixed bottom-2 right-2 ${color} text-white text-xs px-2 py-1 rounded z-40`} title={s.message ?? undefined}>
      AI: {LABELS[s.state] ?? s.state}
      {s.tokens_per_sec ? ` ${s.tokens_per_sec.toFixed(1)} tok/s` : ""}
    </div>
  );
}
