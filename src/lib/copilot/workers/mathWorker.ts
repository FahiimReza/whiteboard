/**
 * CAS Worker (AI Co-Pilot v2 Stage 5): dispatch-only wrapper over
 * mathCore ops. Spawned via `new Worker(new URL(...))` from mathEngine.ts;
 * the client enforces the 10 s timeout by terminating this worker.
 */
import { MATH_OPS, type MathOpName } from "../mathCore";

type MathRequest = { id: number; op: MathOpName; args: unknown[] };

self.addEventListener("message", (event: MessageEvent<MathRequest>) => {
  const { id, op, args } = event.data ?? ({} as MathRequest);
  try {
    const fn = MATH_OPS[op] as ((...a: unknown[]) => unknown) | undefined;
    if (!fn) throw new Error(`Unknown math op "${op}".`);
    const result = fn(...(args ?? []));
    self.postMessage({ id, ok: true, result });
  } catch (e) {
    self.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});
