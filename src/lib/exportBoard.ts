/** Browser download helpers (pure blob plumbing, unit-testable parts). */

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(text: string, filename: string, mime = "text/plain;charset=utf-8"): void {
  downloadBlob(new Blob([text], { type: mime }), filename);
}

export function safeFilename(name: string, ext: string): string {
  const base = name.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, "-") || "board";
  return `${base}.${ext}`;
}

/** Fit `contentW×contentH` into a page, returning a centred draw rect. */
export function fitRect(
  pageW: number,
  pageH: number,
  contentW: number,
  contentH: number,
  margin = 36,
): { x: number; y: number; w: number; h: number } {
  const availW = Math.max(1, pageW - margin * 2);
  const availH = Math.max(1, pageH - margin * 2);
  const scale = Math.min(availW / Math.max(1, contentW), availH / Math.max(1, contentH));
  const w = contentW * scale;
  const h = contentH * scale;
  return { x: margin + (availW - w) / 2, y: margin + (availH - h) / 2, w, h };
}
