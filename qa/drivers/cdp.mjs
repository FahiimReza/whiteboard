// Minimal CDP driver for the installed Tauri WebView2 (step 3/5 verification).
// Usage: node cdp.mjs dom | click <substring> | evalfile <path.js> | waittext <substr> <secs>
import { readFileSync, writeFileSync } from "node:fs";

const list = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const target = list.find((t) => t.type === "page") || list[0];
if (!target) { console.error("no CDP page target"); process.exit(2); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
};
const send = (method, params = {}) => new Promise((res) => {
  const mid = ++id; pending.set(mid, res);
  ws.send(JSON.stringify({ id: mid, method, params }));
});
await send("Runtime.enable");
const evaluate = async (expr) => {
  const msg = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  const r = msg.result;
  if (r.exceptionDetails) return { error: JSON.stringify(r.exceptionDetails).slice(0, 2000) };
  return r.result?.value;
};
const mode = process.argv[2];
if (mode === "setfile") {
  const path = process.argv[3];
  await send("DOM.enable");
  const doc = await send("DOM.getDocument", { depth: -1 });
  const rootId = doc.result.root.nodeId;
  const q = await send("DOM.querySelector", { nodeId: rootId, selector: 'input[type="file"][aria-label="Import backup or markdown file"]' });
  const nodeId = q.result.nodeId;
  if (!nodeId) console.log("import input NOT FOUND");
  else { await send("DOM.setFileInputFiles", { nodeId, files: [path] }); console.log("setfile: " + path); }
} else if (mode === "shot") {
  const path = process.argv[3];
  await send("Page.enable");
  const msg = await send("Page.captureScreenshot", { format: "png" });
  const data = msg.result?.data;
  if (!data) console.log("screenshot failed: " + JSON.stringify(msg).slice(0, 300));
  else { writeFileSync(path, Buffer.from(data, "base64")); console.log("shot: " + path); }
} else if (mode === "dom") {
  console.log(JSON.stringify(await evaluate(`({
    text: document.body.innerText.slice(0, 4000),
    buttons: [...document.querySelectorAll('button')].map(b => b.innerText.trim()).filter(Boolean)
  })`), null, 1));
} else if (mode === "click") {
  const needle = process.argv.slice(3).join(" ");
  const expr = `(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.innerText.includes(${JSON.stringify(needle)}));
    return b ? (b.click(), 'clicked: ' + b.innerText.trim().slice(0,80)) : 'NOT FOUND';
  })()`;
  console.log(JSON.stringify(await evaluate(expr)));
} else if (mode === "evalfile") {
  const code = readFileSync(process.argv[3], "utf8");
  console.log(JSON.stringify(await evaluate(code), null, 1)?.slice(0, 8000));
} else if (mode === "key") {
  // Trusted keyboard events via CDP Input (real Tab navigation etc.)
  // Usage: key Tab [count] | key Escape | key Enter | key ctrl+<letter> | key ctrl+shift+<letter>
  const spec = process.argv[3] || "Tab";
  const count = parseInt(process.argv[4] || "1", 10);
  const press = async (key, code, vk, modifiers) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, modifiers });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
  };
  for (let i = 0; i < count; i++) {
    if (spec === "Tab") await press("Tab", "Tab", 9, 0);
    else if (spec === "shiftTab") await press("Tab", "Tab", 9, 8);
    else if (spec === "Escape") await press("Escape", "Escape", 27, 0);
    else if (spec === "Enter") await press("Enter", "Enter", 13, 0);
    else if (spec === "ctrl+Enter") await press("Enter", "Enter", 13, 2);
    else if (spec.startsWith("ctrl+shift+")) {
      const ch = spec.slice("ctrl+shift+".length);
      await press(ch, "Key" + ch.toUpperCase(), ch.toUpperCase().charCodeAt(0), 10);
    } else if (spec.startsWith("ctrl+")) {
      const ch = spec.slice("ctrl+".length);
      await press(ch, "Key" + ch.toUpperCase(), ch.toUpperCase().charCodeAt(0), 2);
    } else if (spec.length === 1) {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: spec, code: "Key" + spec.toUpperCase(), windowsVirtualKeyCode: spec.toUpperCase().charCodeAt(0), text: spec });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: spec, code: "Key" + spec.toUpperCase() });
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  console.log("sent " + spec + " x" + count);
} else if (mode === "type") {
  const text = process.argv.slice(3).join(" ");
  for (const ch of text) {
    const code = ch === " " ? "Space" : "Key" + ch.toUpperCase();
    const vk = ch === " " ? 32 : ch.toUpperCase().charCodeAt(0);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, code, windowsVirtualKeyCode: vk, text: ch });
    await send("Input.dispatchKeyEvent", { type: "char", key: ch, code, windowsVirtualKeyCode: vk, text: ch });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: ch, code, windowsVirtualKeyCode: vk });
  }
  console.log("typed: " + text.slice(0, 60));
} else if (mode === "insert") {
  const text = process.argv.slice(3).join(" ");
  await send("Input.insertText", { text });
  console.log("inserted: " + text.slice(0, 60));
} else if (mode === "focusinfo") {
  console.log(JSON.stringify(await evaluate(`(() => {
    const a = document.activeElement;
    const dlg = document.querySelector('[role="dialog"]');
    return {
      activeTag: a?.tagName, activeText: (a?.innerText || a?.value || a?.getAttribute?.('aria-label') || '').slice(0, 60),
      inDialog: dlg ? dlg.contains(a) : null,
      dialogLabel: dlg?.getAttribute('aria-label'),
    };
  })()`)));
} else if (mode === "waittext") {
  const needle = process.argv[3];
  const secs = parseInt(process.argv[4] || "30", 10);
  const deadline = Date.now() + secs * 1000;
  let found = false;
  while (Date.now() < deadline) {
    const v = await evaluate(`document.body.innerText.includes(${JSON.stringify(needle)})`);
    if (v === true) { found = true; break; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log(found ? "FOUND" : "TIMEOUT");
} else {
  console.error("unknown mode"); process.exit(2);
}
ws.close();
process.exit(0);
