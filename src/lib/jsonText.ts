/**
 * Pure text hygiene for model output: reasoning-tag stripping and JSON
 * extraction. Thinking models (Bonsai/Qwen3.x family) may leak
 * `<think>…</think>` into `content` depending on server reasoning format;
 * that text must never reach JSON parsers or the user's note.
 */

const THINK_OPEN = /<(think|reasoning|thinking)(?:\s[^>]*)?>/gi;

/** Remove `<think>…</think>` blocks (and an unclosed trailing block). */
export function stripReasoning(text: string): string {
  let out = text.replace(/<(think|reasoning|thinking)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi, "");
  const open = THINK_OPEN.exec(out);
  THINK_OPEN.lastIndex = 0;
  if (open) out = out.slice(0, open.index);
  return out;
}

/**
 * Extract the first JSON object substring from noisy model output:
 * strips reasoning blocks and markdown fences, then slices from the
 * first `{` to the last `}`. Falls back to the stripped text.
 */
export function extractJsonObject(raw: string): string {
  const cleaned = stripReasoning(raw).replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return cleaned.trim();
  return cleaned.slice(start, end + 1).trim();
}

/**
 * Unwrap a `{text: string}` envelope (used when the server grammar forces
 * every free-text reply through the Rewrite schema). Non-envelope input
 * is returned reasoning-stripped, unchanged otherwise.
 */
export function unwrapTextEnvelope(raw: string): string {
  const stripped = stripReasoning(raw);
  try {
    const parsed: unknown = JSON.parse(extractJsonObject(stripped));
    if (parsed && typeof parsed === "object" && "text" in parsed) {
      const text = (parsed as { text?: unknown }).text;
      if (typeof text === "string") return text;
    }
  } catch {
    // Not JSON — plain text reply, return as-is.
  }
  return stripped;
}

/** True when text parses as a canvas-ops JSON object ({layout, items}). */
export function looksLikeCanvasOpsJson(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(extractJsonObject(text));
    if (!parsed || typeof parsed !== "object") return false;
    const obj = parsed as Record<string, unknown>;
    return typeof obj.layout === "string" && Array.isArray(obj.items);
  } catch {
    return false;
  }
}
