import { invoke } from "@tauri-apps/api/core";
import { stripReasoning, unwrapTextEnvelope } from "./jsonText";
import type { ModelSettings } from "./api";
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
    thinking?: string;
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
        ...(opts.thinking === "off" ? { chat_template_kwargs: { enable_thinking: false } } : {}),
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
  opts: { signal?: AbortSignal; onToken?: (accumulated: string) => void; image?: string; thinking?: string } = {},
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
        ...(opts.thinking === "off" ? { chat_template_kwargs: { enable_thinking: false } } : {}),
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

// ---------------------------------------------------------------------------
// Multi-turn chat (AI Co-Pilot v2 Stage 2). Existing llmComplete/llmStream
// signatures above are unchanged for their current callers/tests.
// ---------------------------------------------------------------------------

export type ChatRole = "system" | "user" | "assistant" | "tool";

/** One turn as the chat panel holds it; `images` are data URLs. */
export type ChatTurnInput = { role: ChatRole; content: string; images?: string[] };

export type WireContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export type WireMessage = { role: ChatRole; content: string | WireContentPart[] };

/**
 * Assemble wire messages for the chat endpoint. Image parts are included
 * only when the active model supports vision; on text-only models they are
 * dropped (text kept) so a stored conversation replays sensibly anywhere.
 * Pure — unit-tested directly.
 */
export function buildWireMessages(turns: ChatTurnInput[], vision: boolean): WireMessage[] {
  return turns.map((t) => {
    if (t.role !== "user" || !t.images?.length || !vision) {
      return { role: t.role, content: t.content };
    }
    const parts: WireContentPart[] = [{ type: "text", text: t.content }];
    for (const url of t.images) parts.push({ type: "image_url", image_url: { url } });
    return { role: t.role, content: parts };
  });
}

/**
 * Per-model sampling preset from the registry settings of the active model
 * (Stage 1 Model Manager). All fields optional; unknown/absent → server
 * defaults. b13269 accepts temperature/top_k/top_p/min_p/typical_p and
 * presence/frequency penalties per request (spike-verified 2026-12-16).
 */
export async function llmActiveSampling(): Promise<SamplingOpts> {
  try {
    const { api } = await import("./api");
    const models = await api.listModels();
    const active = models.find((m) => m.active);
    return samplingFromSettings(active?.settings);
  } catch {
    return {};
  }
}

export function samplingFromSettings(s: ModelSettings | undefined | null): SamplingOpts {
  if (!s) return {};
  const out: SamplingOpts = {};
  if (typeof s.temperature === "number") out.temperature = s.temperature;
  if (typeof s.top_p === "number") out.top_p = s.top_p;
  if (typeof s.top_k === "number") out.top_k = s.top_k;
  if (typeof s.min_p === "number") out.min_p = s.min_p;
  if (typeof s.presence_penalty === "number") out.presence_penalty = s.presence_penalty;
  if (typeof s.thinking === "string" && s.thinking.trim() !== "") out.thinking = s.thinking;
  // Per-model token cap (Stage 5): the reasoning budget doubles as the
  // completion cap so a thinking model can't wander unbounded.
  if (typeof s.reasoning_budget === "number" && s.reasoning_budget > 0) out.max_tokens = s.reasoning_budget;
  return out;
}

export type SamplingOpts = {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  typical_p?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
  max_tokens?: number;
  thinking?: string;
};

/**
 * Chat-template thinking toggle fields (Stage 5): only "off" sends
 * `chat_template_kwargs.enable_thinking=false`; "on"/absent keeps the
 * server/template default untouched. Pure — unit-tested directly.
 */
export function thinkingFields(o: SamplingOpts): Record<string, unknown> {
  return o.thinking === "off" ? { chat_template_kwargs: { enable_thinking: false } } : {};
}

function samplingFields(o: SamplingOpts): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of ["temperature", "top_p", "top_k", "min_p", "typical_p", "presence_penalty", "frequency_penalty", "max_tokens"] as const) {
    const v = o[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

async function chatEndpoint(visionNeeded: boolean): Promise<{ port: number; token: string; vision: boolean }> {
  const [port, token, , vision] = await llmEndpoint();
  if (visionNeeded && !vision) {
    throw new Error(
      "The active AI model is text-only and cannot see images. Download and switch to a vision model in Settings → Local AI models.",
    );
  }
  return { port, token, vision };
}

/** Non-streaming multi-turn chat. Reasoning (when the server separates it) is returned apart from content. */
export async function llmChat(
  turns: ChatTurnInput[],
  opts: { signal?: AbortSignal; sampling?: SamplingOpts; timeoutMs?: number } = {},
): Promise<{ content: string; reasoning: string }> {
  const needsVision = turns.some((t) => t.role === "user" && t.images?.length);
  const { port, token, vision } = await chatEndpoint(needsVision);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 300_000);
  const onAbort = () => ctrl.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: "local",
        messages: buildWireMessages(turns, vision),
        temperature: opts.sampling?.temperature ?? 0.3,
        ...samplingFields(opts.sampling ?? {}),
        ...thinkingFields(opts.sampling ?? {}),
      }),
      signal: ctrl.signal,
    });
  } catch (e) {
    if (opts.signal?.aborted) throw new Error("AI request cancelled.");
    throw unreachable(port, e);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Local AI server returned ${res.status}: ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  const msg = data?.choices?.[0]?.message;
  const content = typeof msg?.content === "string" ? stripReasoning(msg.content) : "";
  const reasoning = typeof msg?.reasoning_content === "string" ? msg.reasoning_content : "";
  return { content, reasoning };
}

/**
 * Streaming multi-turn chat. `onToken` gets accumulated visible content
 * (reasoning stripped); `onReasoning` gets accumulated reasoning text when
 * the server sends it as `reasoning_content` deltas. Resolves with both.
 */
export async function llmStreamChat(
  turns: ChatTurnInput[],
  opts: {
    signal?: AbortSignal;
    onToken?: (accumulatedContent: string) => void;
    onReasoning?: (accumulatedReasoning: string) => void;
    sampling?: SamplingOpts;
  } = {},
): Promise<{ content: string; reasoning: string }> {
  const needsVision = turns.some((t) => t.role === "user" && t.images?.length);
  const { port, token, vision } = await chatEndpoint(needsVision);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: "local",
        messages: buildWireMessages(turns, vision),
        stream: true,
        temperature: opts.sampling?.temperature ?? 0.3,
        ...samplingFields(opts.sampling ?? {}),
        ...thinkingFields(opts.sampling ?? {}),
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
  let reasoning = "";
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
        const delta = json?.choices?.[0]?.delta;
        if (typeof delta?.reasoning_content === "string" && delta.reasoning_content) {
          reasoning += delta.reasoning_content;
          opts.onReasoning?.(reasoning);
        }
        if (typeof delta?.content === "string" && delta.content) {
          accumulated += delta.content;
          opts.onToken?.(stripReasoning(accumulated));
        }
      } catch {
        // partial SSE line split across chunks; ignore and continue
      }
    }
  }
  return { content: stripReasoning(accumulated), reasoning };
}
