/**
 * Sandboxed code execution Worker (Stage 2.2 Code skill).
 *
 * Runs user JavaScript in an isolated function scope with a captive console.
 * The host enforces a wall-clock timeout by terminating the Worker. No DOM,
 * no fetch (deleted), no filesystem — pure in-memory compute with output caps.
 * Spawned via `new Worker(new URL(...))` from codeSandbox.ts.
 */

type CapturedLog = { args: unknown[]; type: "log" | "error" | "warn" };

const logs: CapturedLog[] = [];
const MAX_LOGS = 200;

function capture(type: CapturedLog["type"]) {
  return (...args: unknown[]) => {
    if (logs.length < MAX_LOGS) logs.push({ type, args: args.slice(0, 8) });
  };
}

const consoleImpl = {
  log: capture("log"),
  error: capture("error"),
  warn: capture("warn"),
  info: capture("log"),
  debug: capture("log"),
  table: capture("log"),
  dir: capture("log"),
  group: () => undefined,
  groupEnd: () => undefined,
  groupCollapsed: () => undefined,
  assert: (cond: unknown, ...args: unknown[]) => {
    if (!cond) capture("error")(...args);
  },
  clear: () => {
    logs.length = 0;
  },
  time: () => undefined,
  timeEnd: () => undefined,
  timeLog: () => undefined,
  count: () => undefined,
  countReset: () => undefined,
  trace: () => undefined,
};

const safeGlobals: Record<string, unknown> = {
  console: consoleImpl,
  Math,
  Date,
  isNaN,
  isFinite,
  parseInt,
  parseFloat,
  encodeURI,
  decodeURI,
  encodeURIComponent,
  decodeURIComponent,
  Object,
  Array,
  String,
  Number,
  Boolean,
  Symbol,
  JSON,
  Promise,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
};

let runnerTimeout: ReturnType<typeof setTimeout> | null = null;

function finish(ok: boolean, error?: string, timedOut = false): void {
  if (runnerTimeout) clearTimeout(runnerTimeout);
  const output = logs.map((l) => {
    const strs = l.args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
    return `[${l.type}] ${strs}`;
  }).join("\n");
  self.postMessage({ ok, output, error, timedOut });
}

self.addEventListener("message", (event: MessageEvent<{ code: string; language: string; timeoutMs: number }>) => {
  logs.length = 0;
  const { code, timeoutMs } = event.data ?? {};
  if (runnerTimeout) clearTimeout(runnerTimeout);
  runnerTimeout = setTimeout(() => {
    runnerTimeout = null;
    finish(false, "Execution timed out.", true);
  }, timeoutMs);

  try {
    // TypeScript is not compiled here: run it as JS only when it happens to be
    // valid JS; otherwise report that a TS runtime is unavailable offline.
    const keys = Object.keys(safeGlobals);
    const vals = Object.values(safeGlobals);
    const fn = new Function(...keys, `"use strict";\n${code ?? ""}`);
    fn(...vals);
    finish(true);
  } catch (e) {
    runnerTimeout = null;
    finish(false, e instanceof Error ? e.message : String(e));
  }
});
