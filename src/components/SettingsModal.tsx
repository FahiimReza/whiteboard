import { useEffect, useState } from "react";
import { api, type SaveSettingsResult } from "@/lib/api";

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
      })
      .catch((e) => setError(String(e)));
  }, [open]);

  if (!open) return null;

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const saved = await api.saveSettings({ ngl: layers, threads, ctx });
      onSaved(saved);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded p-4 w-80 space-y-2" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold">Settings</div>
        <label className="block">
          GPU layers (ngl, 99 = all){" "}
          <input type="number" min={0} max={999} value={layers} onChange={(e) => setLayers(+e.target.value)} className="border w-full" />
        </label>
        <label className="block">
          Threads (0 = auto){" "}
          <input type="number" min={0} max={64} value={threads} onChange={(e) => setThreads(+e.target.value)} className="border w-full" />
        </label>
        <label className="block">
          Context size{" "}
          <input type="number" min={512} max={131072} step={512} value={ctx} onChange={(e) => setCtx(+e.target.value)} className="border w-full" />
        </label>
        <p className="text-xs text-gray-500">Saving restarts the local AI server with the new values.</p>
        {error && <div className="text-sm text-red-600 break-words">{error}</div>}
        <div className="flex gap-2">
          <button className="bg-black text-white rounded px-2 py-1 disabled:opacity-50" onClick={save} disabled={saving}>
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
