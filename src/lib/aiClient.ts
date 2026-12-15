import { invoke } from "@tauri-apps/api/core";

/**
 * Call the local llama.cpp server with a JSON-schema-constrained prompt.
 * `schema` must be a strict JSON Schema (all properties required,
 * additionalProperties: false) — see lib/schemas.ts.
 */
export async function llmComplete(prompt: string, schema: unknown): Promise<string> {
  const [port, token] = await invoke<[number, string]>("llm_info");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 300_000);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: "local",
        messages: [{ role: "user", content: prompt }],
        response_format: { type: "json_schema", json_schema: { name: "out", schema, strict: true } },
        temperature: 0.2,
      }),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new Error(`Could not reach local AI server on port ${port}. Is it still loading? (${String(e)})`);
  } finally {
    clearTimeout(timer);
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
  return content;
}
