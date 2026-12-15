// Focused cluster diagnosis: API-level cluster call + UI cluster with full dumps.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function main() {
  const targets = await (await fetch("http://127.0.0.1:9222/json/list")).json();
  const page = targets.find(t => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
  let id = 0; const pending = new Map(); const exceptions = [];
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method === "Runtime.exceptionThrown") exceptions.push(msg.params.exceptionDetails?.exception?.description || "unknown");
    if (msg.method === "Page.javascriptDialogOpening") send("Page.handleJavaScriptDialog", { accept: true });
  });
  await send("Runtime.enable"); await send("Page.enable");
  const evalJs = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    const res = r.result;
    if (res?.exceptionDetails) return "EXC: " + (res.exceptionDetails.exception?.description || "").slice(0, 300);
    return res?.result?.value;
  };
  const invoke = (cmd, args) => evalJs(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args || {})})`);
  const clickByText = (s) => evalJs(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.innerText?.includes(${JSON.stringify(s)})&&x.offsetParent!==null); if(!b) return false; b.click(); return true; })()`);
  const paletteError = () => evalJs(`document.querySelector('.fixed.inset-0 .text-red-600')?.innerText || ''`);
  const openPalette = async () => { await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true}))`); await sleep(600); return evalJs(`[...document.querySelectorAll('button')].some(x=>x.innerText?.includes('Cluster & Organize'))`); };
  const setNote = async (text) => { await evalJs(`(() => { const t=document.querySelector('textarea'); const s=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set; s.call(t,${JSON.stringify(text)}); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`); await sleep(1200); };
  const canvasEls = async (boardId) => { const raw = await invoke("get_canvas", { boardId }); if (typeof raw !== "string") return []; try { return JSON.parse(raw).elements || []; } catch { return []; } };
  async function poll(fn, ms, iv = 3000) { const t0 = Date.now(); let last; while (Date.now() - t0 < ms) { last = await fn(); if (last?.done) return last; await sleep(iv); } return { done: false, ...(last || {}) }; }
  async function runAction(label) { if (!(await openPalette())) return "palette-open-failed"; if (!(await clickByText(label))) return "button-not-found"; return "ok"; }

  // setup board
  await clickByText("+ New"); await sleep(1500);
  let boards = await invoke("list_boards");
  const board = boards.reduce((a, b) => (b.id > (a?.id ?? -1) ? b : a), null);
  const boardId = board.id;
  console.log("board:", JSON.stringify(board));
  await poll(async () => ({ done: (await evalJs(`!document.body.innerText.includes('Loading board')`)) === true }), 30000, 1000);
  await sleep(1000);

  // flowchart once to create canvas texts
  await setNote("User opens login page. User submits credentials. System validates password. If wrong, show error. If correct, create session. Redirect to dashboard.");
  console.log("flowchart dispatch:", await runAction("Generate Flowchart"));
  let p = await poll(async () => { const els = await canvasEls(boardId); return { done: els.filter(e => e.type === "rectangle").length >= 3, els }; }, 240000);
  console.log("flowchart done:", p.done, "paletteErr:", await paletteError());

  // --- API-level cluster call (isolate model vs UI) ---
  const els0 = await canvasEls(boardId);
  const items = els0.filter(e => e.type === "text").map(e => ({ id: e.id, text: e.text }));
  console.log("canvas text items:", JSON.stringify(items.map(i => i.text)));
  const [port, token] = await invoke("llm_info");
  const clusterSchema = { type: "object", properties: { clusters: { type: "array", items: { type: "object", properties: { name: { type: "string" }, ids: { type: "array", items: { type: "string" } } }, required: ["name", "ids"], additionalProperties: false } } }, required: ["clusters"], additionalProperties: false };
  const prompt = `Group the following whiteboard text items into named topic clusters. Every item id must appear in exactly one cluster. Use only the ids given.\n\n` + items.map(i => `- id=${i.id}: ${i.text}`).join("\n");
  const t0 = Date.now();
  const apiRes = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ model: "local", messages: [{ role: "user", content: prompt }], response_format: { type: "json_schema", json_schema: { name: "out", schema: clusterSchema, strict: true } }, temperature: 0.2 }) });
  const apiText = await apiRes.text();
  console.log(`API cluster HTTP ${apiRes.status} in ${((Date.now()-t0)/1000).toFixed(1)}s body:`, apiText.slice(0, 900));

  // --- UI cluster ---
  console.log("cluster dispatch:", await runAction("Cluster & Organize"));
  const beforeTexts = new Set(items.map(i => i.text));
  p = await poll(async () => {
    const els = await canvasEls(boardId);
    const texts = els.filter(e => e.type === "text").map(e => ({ text: e.text, fs: e.fontSize, x: Math.round(e.x), y: Math.round(e.y) }));
    const newTexts = texts.filter(t => !beforeTexts.has(t.text));
    const err = await paletteError().catch(() => "");
    return { done: newTexts.length > 0 || err.length > 0, texts, newTexts, err };
  }, 240000);
  console.log("cluster poll done:", p.done);
  console.log("palette error:", p.err || "(none)");
  console.log("new texts (headers?):", JSON.stringify(p.newTexts));
  console.log("all texts sample:", JSON.stringify((p.texts || []).slice(0, 20)));
  console.log("exceptions:", exceptions.slice(0, 3));

  // cleanup board via UI
  await evalJs(`(() => { const n=[...document.querySelectorAll('aside button')].find(x=>x.innerText.trim()===${JSON.stringify(board.name)}); if(!n) return 'nf'; const bs=n.parentElement.querySelectorAll('button'); bs[bs.length-1].click(); return 'clicked'; })()`);
  await sleep(2000);
  boards = await invoke("list_boards");
  console.log("boards after cleanup:", JSON.stringify(boards));
  ws.close(); process.exit(0);
}
main().catch(e => { console.error("ERR", e); process.exit(2); });
