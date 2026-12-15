import { invoke } from "@tauri-apps/api/core";
import { stripReasoning, unwrapTextEnvelope } from "./jsonText";
import { RewriteJsonSchema } from "./schemas";

export { stripReasoning, extractJsonObject, unwrapTextEnvelope } from "./jsonText";

async function llmEndpoint(): Promise<[number, string, string, boolean]> {
  return invoke<[number, string, string, boolean]>("llm_info");
}

/** Active model id + whether it accepts image input (vision models). */
export async function llmModelInfo(): Promise<{ modelId: string; vision: boolean }> {
  const [, , modelId, vision] = await llmEndpoint();
  return { modelId, vision };
}

async function requireVision(image: string | undefined): Promise<void> {
  if (!image) return;
  const { vision } = await llmModelInfo();
  if (!vision) {
    throw new Error(
      "The active AI model is text-only and cannot see images. Download and switch to a vision model (e.g. Bonsai 2 4B) in Settings → AI models.",
    );
  }
}

type ChatContent =
  | string
  | [
      { type: "text"; text: string },
      { type: "image_url"; image_url: { url: string } },
    ];

function userContent(prompt: string, image?: string): ChatContent {
  if (!image) return prompt;
  return [
    { type: "text", text: prompt },
    { type: "image_url", image_url: { url: image } },
  ];
}

function unreachable(port: number, e: unknown): Error {
  return new Error(
    `Could not reach the local AI server on port ${port}. It may still be loading, or it failed to start — check the status pill (bottom right) and llama-server.log. (${String(e)})`,
  );
}

/**
 * Call the local llama.cpp server with a JSON-schema-constrained prompt.
 * `schema` must be a strict JSON Schema (all properties required,
 * additionalProperties: false) — see lib/schemas.ts.
 * Pass `signal` to cancel (#23); aborts surface as "AI request cancelled".
 */
export async function llmComplete(
  prompt: string,
  schema: unknown,
  signal?: AbortSignal,
  opts: {
    temperature?: number;
    image?: string;
    top_p?: number;
    top_k?: number;
    min_p?: number;
    presence_penalty?: number;
    max_tokens?: number;
  } = {},
): Promise<string> {
  await requireVision(opts.image);
  const [port, token] = await llmEndpoint();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 300_000);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: "local",
        messages: [{ role: "user", content: userContent(prompt, opts.image) }],
        response_format: { type: "json_schema", json_schema: { name: "out", schema, strict: true } },
        temperature: opts.temperature ?? 0.2,
        ...(opts.top_p !== undefined ? { top_p: opts.top_p } : {}),
        ...(opts.top_k !== undefined ? { top_k: opts.top_k } : {}),
        ...(opts.min_p !== undefined ? { min_p: opts.min_p } : {}),
        ...(opts.presence_penalty !== undefined ? { presence_penalty: opts.presence_penalty } : {}),
        ...(opts.max_tokens !== undefined ? { max_tokens: opts.max_tokens } : {}),
      }),
      signal: ctrl.signal,
    });
  } catch (e) {
    if (signal?.aborted) throw new Error("AI request cancelled.");
    throw unreachable(port, e);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Local AI server returned ${res.status}: ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new Error("Local AI server returned no content");
  }
  return stripReasoning(content);
}

/**
 * Free-text completion through the strict Rewrite envelope
 * (`{"text": …}`): same server-grammar discipline as structured calls,
 * with the envelope unwrapped. Reasoning text never reaches the caller.
 */
export async function llmCompleteText(
  prompt: string,
  signal?: AbortSignal,
  opts: { temperature?: number; image?: string } = {},
): Promise<string> {
  const raw = await llmComplete(prompt, RewriteJsonSchema, signal, opts);
  return unwrapTextEnvelope(raw);
}

/**
 * Stream a plain chat completion token-by-token (#23).
 * `onToken` receives the accumulated text so far. Aborting `signal`
 * stops the request; the partial text accumulated is kept by the caller
 * via onToken snapshots. Resolves with the full text.
 */
export async function llmStream(
  prompt: string,
  opts: { signal?: AbortSignal; onToken?: (accumulated: string) => void; image?: string } = {},
): Promise<string> {
  await requireVision(opts.image);
  const [port, token] = await llmEndpoint();
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: "local",
        messages: [{ role: "user", content: userContent(prompt, opts.image) }],
        stream: true,
        temperature: 0.3,
      }),
      signal: opts.signal,
    });
  } catch (e) {
    if (opts.signal?.aborted) throw new Error("cancelled");
    throw unreachable(port, e);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Local AI server returned ${res.status}: ${body.slice(0, 300)}`);
  }
  if (!res.body) throw new Error("Local AI server returned no streaming body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let accumulated = "";
  let buffer = "";
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (e) {
      if (opts.signal?.aborted) throw new Error("cancelled");
      throw e;
    }
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") continue;
      try {
        const json = JSON.parse(payload);
        const delta: string | undefined = json?.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta) {
          accumulated += delta;
          opts.onToken?.(stripReasoning(accumulated));
        }
      } catch {
        // partial SSE line split across chunks; ignore and continue
      }
    }
  }
  return stripReasoning(accumulated);
}
