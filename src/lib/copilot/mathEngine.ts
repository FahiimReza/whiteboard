/**
 * Main-thread client for the CAS engine (AI Co-Pilot v2 Stage 5).
 * In the app: spawns workers/mathWorker.ts (module Worker, mathjs off the
 * UI thread) with a promise map by id, a 10 s timeout, and terminate-on-hang
 * (respawn on next call) — same pattern as agent/codeSandbox. In vitest/node
 * (no Worker global): falls back to calling mathCore directly, so the engine
 * unit suite exercises the identical op implementations.
 */
import type { MathOpName } from "./mathCore";

export type MathEngine = {
  call: <K extends MathOpName>(op: K, ...args: Parameters<(typeof import("./mathCore"))["MATH_OPS"][K]>) => Promise<ReturnType<(typeof import("./mathCore"))["MATH_OPS"][K]>>;
};

const TIMEOUT_MS = 10_000;

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

function getWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  if (!worker) {
    worker = new Worker(new URL("./workers/mathWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const { id, ok, result, error } = ev.data ?? ({} as any);
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      clearTimeout(p.timer);
      if (ok) p.resolve(result);
      else p.reject(new Error(error ?? "math worker error"));
    };
    worker.onerror = () => {
      terminateWorker();
      for (const [id, p] of [...pending]) {
        pending.delete(id);
        clearTimeout(p.timer);
        p.reject(new Error("math worker crashed"));
      }
    };
  }
  return worker;
}

function terminateWorker(): void {
  if (worker) {
    worker.terminate();
    worker = null;
  }
}

async function callViaWorker(op: string, args: unknown[]): Promise<unknown> {
  const w = getWorker();
  if (!w) throw new Error("no worker");
  const id = ++seq;
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      terminateWorker(); // terminate-on-hang: a hung op must not wedge the engine
      reject(new Error(`Math engine timed out after ${TIMEOUT_MS}ms on "${op}".`));
    }, TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    w.postMessage({ id, op, args });
  });
}

let corePromise: Promise<typeof import("./mathCore")> | null = null;
async function loadCore() {
  if (!corePromise) corePromise = import("./mathCore");
  return corePromise;
}

export async function callMath<K extends MathOpName>(
  op: K,
  ...args: Parameters<(typeof import("./mathCore"))["MATH_OPS"][K]>
): Promise<ReturnType<(typeof import("./mathCore"))["MATH_OPS"][K]>> {
  if (typeof Worker !== "undefined") {
    try {
      return (await callViaWorker(op, args as unknown[])) as ReturnType<(typeof import("./mathCore"))["MATH_OPS"][K]>;
    } catch (e) {
      // Fall through to in-process core on worker failure (hang/crash):
      // correctness over placement — a hung worker must not block solving.
      if (e instanceof Error && /timed out/.test(e.message)) throw e;
    }
  }
  const core = await loadCore();
  const fn = core.MATH_OPS[op] as (...a: unknown[]) => unknown;
  return fn(...(args as unknown[])) as ReturnType<(typeof import("./mathCore"))["MATH_OPS"][K]>;
}

/** Default engine client used by the solver + math skill. */
export const mathEngine: MathEngine = {
  call: ((op: string, ...args: unknown[]) =>
    (callMath as (o: string, ...a: unknown[]) => Promise<unknown>)(op, ...args)) as MathEngine["call"],
};
