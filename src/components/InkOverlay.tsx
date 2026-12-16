import { useState } from "react";
import type { InkBlockResult } from "@/lib/copilot/handwriting";

export type InkOverlayItem = {
  groupHash: string;
  bbox: { x: number; y: number; w: number; h: number };
  text: string;
  correctedText: string | null;
  confidence: number | null;
  latex: string | null;
  source: InkBlockResult["source"];
  error?: string;
};

type Props = {
  items: InkOverlayItem[];
  scrollX: number;
  scrollY: number;
  zoom: number;
  onCorrect: (groupHash: string, correctedText: string) => Promise<void>;
  onTranscribe: () => void;
};

/**
 * Handwriting readings floating over the canvas (AI Co-Pilot v2 Stage 3).
 * Positions use the Excalidraw viewport transform:
 *   screen = (world + scroll) * zoom
 * Click a reading to correct it; corrections persist in DB v6 and override
 * the model transcription everywhere.
 */
export default function InkOverlay({ items, scrollX, scrollY, zoom, onCorrect, onTranscribe }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  if (!items.length) return null;

  const toScreen = (w: number) => (w) * zoom;

  return (
    <div className="absolute inset-0 pointer-events-none z-30" aria-label="Handwriting readings">
      {items.map((it) => {
        const left = toScreen(it.bbox.x + scrollX);
        const top = toScreen(it.bbox.y + scrollY);
        const width = Math.max(120, toScreen(Math.max(it.bbox.w, 120 / zoom)));
        const label = it.source === "unavailable"
          ? (it.error ? "Not transcribed" : "Reading…")
          : it.correctedText
            ? `You corrected this to: "${it.correctedText}"`
            : `I read this as: "${it.text}"${it.confidence != null ? ` (${Math.round(it.confidence * 100)}%)` : ""}${it.latex ? ` · $${it.latex}$` : ""}`;
        return (
          <div
            key={it.groupHash}
            className="absolute pointer-events-auto"
            style={{ left, top, width }}
          >
            {editing === it.groupHash ? (
              <div className="rounded-lg border border-blue-300 dark:border-blue-700 bg-white dark:bg-[#181C22] shadow-lg p-2 space-y-1.5">
                <label className="text-[11px] font-medium text-slate-600 dark:text-slate-300" htmlFor={`ink-edit-${it.groupHash.slice(0, 8)}`}>
                  Correction for this ink (saved reading: “{it.text}”)
                </label>
                <textarea
                  id={`ink-edit-${it.groupHash.slice(0, 8)}`}
                  aria-label="Correction text"
                  className="w-full text-xs p-1.5 rounded border border-slate-300 dark:border-[#2A303B] bg-white dark:bg-[#111419]"
                  rows={2}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    className="px-2 py-0.5 text-[11px] rounded-md bg-blue-600 text-white hover:bg-blue-700"
                    onClick={() => {
                      void onCorrect(it.groupHash, draft).then(() => setEditing(null));
                    }}
                  >
                    Save correction
                  </button>
                  <button
                    type="button"
                    className="px-2 py-0.5 text-[11px] rounded-md border border-slate-300 dark:border-slate-600"
                    onClick={() => setEditing(null)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className={`block w-full text-left text-[11px] leading-tight px-2 py-1 rounded-md border shadow-xs backdrop-blur-sm ${
                  it.correctedText
                    ? "bg-violet-50/90 dark:bg-violet-950/70 border-violet-300 dark:border-violet-700 text-violet-800 dark:text-violet-200"
                    : it.source === "unavailable"
                      ? "bg-amber-50/90 dark:bg-amber-950/70 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200"
                      : "bg-white/85 dark:bg-[#181C22]/85 border-slate-300 dark:border-[#2A303B] text-slate-700 dark:text-slate-200"
                }`}
                title={it.source === "unavailable" ? "Click to transcribe this ink" : "Click to correct this reading"}
                onClick={() => {
                  if (it.source === "unavailable") onTranscribe();
                  else {
                    setDraft(it.correctedText ?? it.text);
                    setEditing(it.groupHash);
                  }
                }}
              >
                {label}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
