// UI E2E: drives the real Tauri webview via CDP — creates a scratch board,
// runs all 4 Ctrl+K AI actions through the actual palette, verifies results,
// then deletes the scratch board via the UI.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function report(name, pass, detail = "") {
  results.push({ name, pass, detail: String(detail).slice(0, 400) });
  console.log(`${pass ? "[PASS]" : "[FAIL]"} ${name} ${detail ? "— " + String(detail).slice(0, 250) : ""}`);
}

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
  await send("Runtime.enable"); await send("Page.enable"); await send("Log.enable");

  const evalJs = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    const res = r.result;
    if (res?.exceptionDetails) return "EXC: " + (res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails).slice(0, 400));
    return res?.result?.value;
  };
  const invoke = (cmd, args) => evalJs(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args || {})})`);
  const clickByText = (substr) => evalJs(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.innerText && x.innerText.includes(${JSON.stringify(substr)}) && x.offsetParent !== null); if (!b) return false; b.click(); return true; })()`);
  const paletteOpen = () => evalJs(`[...document.querySelectorAll('button')].some(x => x.innerText?.includes('Cluster & Organize'))`);
  const paletteError = () => evalJs(`document.querySelector('.fixed.inset-0 .text-red-600')?.innerText || ''`);
  const openPalette = async () => {
    await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'k', ctrlKey:true, bubbles:true}))`);
    await sleep(600);
    return paletteOpen();
  };
  const noteValue = () => evalJs(`document.querySelector('textarea')?.value ?? ''`);
  const setNote = async (text) => {
    const ok = await evalJs(`(() => { const t = document.querySelector('textarea'); if (!t) return false; const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set; setter.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
    await sleep(1200); // debounced autosave 500ms
    return ok;
  };
  const canvasSummary = async (boardId) => {
    const raw = await invoke("get_canvas", { boardId });
    if (typeof raw !== "string") return { count: -1, texts: [], headers24: 0, rects: 0 };
    try {
      const els = JSON.parse(raw).elements || [];
      return {
        count: els.length,
        texts: els.filter(e => e.type === "text").map(e => e.text),
        headers24: els.filter(e => e.type === "text" && e.fontSize === 24).length,
        rects: els.filter(e => e.type === "rectangle").length,
      };
    } catch { return { count: -99, texts: [], headers24: 0, rects: 0 }; }
  };
  async function poll(fn, timeoutMs, interval = 3000) {
    const t0 = Date.now(); let last;
    while (Date.now() - t0 < timeoutMs) { last = await fn(); if (last?.done) return { done: true, last }; await sleep(interval); }
    return { done: false, last };
  }
  async function runAction(label) {
    if (!(await openPalette())) return { ok: false, err: "palette did not open" };
    if (!(await clickByText(label))) return { ok: false, err: "action button not found" };
    return { ok: true };
  }

  // --- setup: new scratch board (or resume with existing one) ---
  const resume = process.argv[2] === "resume";
  const boards0 = await invoke("list_boards");
  if (resume && Array.isArray(boards0) && boards0.length === 2) {
    await evalJs(`(() => { const b = [...document.querySelectorAll('aside button')].find(x => x.innerText.trim() === 'New Board'); b?.click(); return !!b; })()`);
    await sleep(1500);
  } else {
    await clickByText("+ New");
    await sleep(1500);
  }
  let boards = await invoke("list_boards");
  const testBoard = boards.reduce((a, b) => (b.id > (a?.id ?? -1) ? b : a), null);
  report("setup: scratch board created", !!testBoard && boards.length === 2, `boards=${JSON.stringify(boards)}`);
  const boardId = testBoard.id;
  await poll(async () => ({ done: (await evalJs(`!document.body.innerText.includes('Loading board')`)) === true }), 30000, 1000);
  await sleep(1000);

  let r; let p;
  if (!resume) {
  // --- 1. Summarize ---
  const sample = "Team meeting Tuesday. Alice to fix login bug by Friday. Bob will review PR #42. Deploy scheduled Monday 9am. Need staging server credentials from IT.";
  await setNote(sample);
  let r = await runAction("Summarize & Extract Tasks");
  let p = await poll(async () => { const v = await noteValue(); const e = await paletteError().catch(() => ""); return { done: /## Summary/.test(v) && /- \[ \]/.test(v), v, e }; }, 240000);
  report("summarize: summary + checklist appended", p.done === true, p.done ? (String(p.last?.v).split("\n").slice(-8).join(" | ")) : `paletteError=${p.last?.e} noteTail=${String(p.last?.v).slice(-200)}`);
  if (!r.ok) report("summarize action dispatch", false, r.err);

  // --- 2. Rewrite ---
  const rough = "login flow is broken users cant get in password reset email never arrives also session expires too fast fix all this before launch friday";
  await setNote(rough);
  r = await runAction("Expand / Rewrite Note");
  p = await poll(async () => { const v = await noteValue(); const e = await paletteError().catch(() => ""); return { done: v !== rough && v.length > 40 && /login/i.test(v), v, e }; }, 240000);
  report("rewrite: note rewritten", p.done === true, p.done ? String(p.last?.v).slice(0, 200) : `paletteError=${p.last?.e} note=${String(p.last?.v).slice(0, 150)}`);
  if (!r.ok) report("rewrite action dispatch", false, r.err);
  } // end if (!resume)

  // --- 3. Flowchart ---
  await setNote("User opens login page. User submits credentials. System validates password. If wrong, show error. If correct, create session. Redirect to dashboard.");
  const before = await canvasSummary(boardId);
  r = await runAction("Generate Flowchart");
  p = await poll(async () => { const c = await canvasSummary(boardId); const e = await paletteError().catch(() => ""); return { done: c.rects >= 3, c, e }; }, 240000);
  report("flowchart: rectangles drawn", p.done === true, p.done ? `rects=${p.last.c.rects} texts=${JSON.stringify(p.last.c.texts.slice(0, 8))}` : `before=${JSON.stringify(before)} now=${JSON.stringify(p.last?.c)} paletteError=${p.last?.e}`);
  if (!r.ok) report("flowchart action dispatch", false, r.err);

  // --- 4. Cluster ---
  r = await runAction("Cluster & Organize");
  p = await poll(async () => { const c = await canvasSummary(boardId); const e = await paletteError().catch(() => ""); return { done: c.headers24 >= 1, c, e }; }, 240000);
  report("cluster: topic headers created", p.done === true, p.done ? `headers24=${p.last.c.headers24} texts=${JSON.stringify(p.last.c.texts.slice(0, 10))}` : `now=${JSON.stringify(p.last?.c)} paletteError=${p.last?.e}`);
  if (!r.ok) report("cluster action dispatch", false, r.err);

  report("no uncaught exceptions during tests", exceptions.length === 0, exceptions.slice(0, 3).join(" ;; "));

  // --- cleanup via UI delete (dialog auto-accepted) ---
  const deleted = await evalJs(`(() => { const rows = [...document.querySelectorAll('aside button')]; const nameBtn = rows.find(x => x.innerText.trim() === ${JSON.stringify(testBoard.name)}); if (!nameBtn) return 'name-not-found'; const rowBtns = nameBtn.parentElement.querySelectorAll('button'); const del = rowBtns[rowBtns.length - 1]; del.click(); return 'clicked-delete'; })()`);
  await sleep(2000);
  boards = await invoke("list_boards");
  report("cleanup: scratch board deleted", Array.isArray(boards) && boards.length === 1 && boards[0].name === "Board 1", `deleteClick=${deleted} boards=${JSON.stringify(boards)}`);

  const passed = results.filter(x => x.pass).length;
  console.log(`\n==== ${passed}/${results.length} passed ====`);
  ws.close();
  process.exit(passed === results.length ? 0 : 1);
}
main().catch(e => { console.error("TEST HARNESS ERROR", e); process.exit(2); });
