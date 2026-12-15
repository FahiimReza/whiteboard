// Probe: is remote debugging on for the running instance? Can we invoke Tauri commands?
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function main() {
  let targets = null;
  try { targets = await (await fetch("http://127.0.0.1:9222/json/list")).json(); } catch (e) { console.log("9222 unreachable:", String(e)); process.exit(2); }
  console.log("targets:", targets.map(t => t.url));
  const page = targets.find(t => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
  let id = 0; const pending = new Map();
  ws.addEventListener("message", (m) => { const msg = JSON.parse(m.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } });
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send("Runtime.enable");
  const evalJs = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    const res = r.result;
    if (res?.exceptionDetails) return "EXC: " + (res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails).slice(0,400));
    return res?.result?.value;
  };
  console.log("internals:", await evalJs("typeof window.__TAURI_INTERNALS__"));
  console.log("boards:", await evalJs("window.__TAURI_INTERNALS__.invoke('list_boards')"));
  const info = await evalJs("window.__TAURI_INTERNALS__.invoke('llm_info')");
  console.log("llm_info port:", Array.isArray(info) ? info[0] : info, "tokenPresent:", Array.isArray(info) && typeof info[1] === "string" && info[1].length > 0);
  console.log("textareas:", await evalJs("[...document.querySelectorAll('textarea')].map(t=>({cls:t.className.slice(0,40), val:t.value.slice(0,30)})).length"));
  console.log("body has Downloaded-ready pill:", await evalJs("document.body.innerText.includes('AI: ready')"));
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
