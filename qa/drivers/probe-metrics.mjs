// Get llm port/token from running app, then probe llama-server endpoints (no token printed).
const targets = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const page = targets.find(t => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
let id = 0; const pending = new Map();
ws.addEventListener("message", (m) => { const msg = JSON.parse(m.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } });
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable");
const r = await send("Runtime.evaluate", { expression: `window.__TAURI_INTERNALS__.invoke('llm_info')`, returnByValue: true, awaitPromise: true });
const [port, token] = r.result.result.value;
ws.close();
console.log("port:", port);
for (const path of ["/metrics", "/slots", "/health", "/props"]) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    const text = await res.text();
    console.log(`\n=== GET ${path} -> ${res.status} (len ${text.length}) ===`);
    console.log(text.slice(0, 1500));
  } catch (e) { console.log(path, "FAILED", String(e)); }
}
