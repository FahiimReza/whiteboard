/**
 * Main-thread side of the code sandbox. Spawns codeSandboxWorker.ts as a
 * module Worker and enforces the wall-clock timeout by terminating it.
 * Only imported by the app (never by vitest), where the skill receives a
 * fake sandbox instead.
 */

import type { CodeSandbox } from "./skills/code";

let worker: Worker | null = null;

function getWorker(): Worker {
  if (!worker) {
    // Vite requires the worker URL inline here for static detection → emits a chunk.
    worker = new Worker(new URL("./codeSandboxWorker.ts", import.meta.url), { type: "module" });
  }
  return worker;
}

export function createCodeSandbox(timeoutMs = 10_000): CodeSandbox {
  return async (code: string, language: string): Promise<{ ok: boolean; output: string; error?: string; timedOut: boolean }> => {
    const w = getWorker();
    const done = Promise.race([
      new Promise<{ ok: boolean; output: string; error?: string; timedOut: boolean }>((resolve) => {
        w.onmessage = (event: MessageEvent<{ ok: boolean; output: string; error?: string; timedOut: boolean }>) => {
          resolve(event.data);
        };
      }),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("sandbox worker did not respond")), timeoutMs + 5000);
      }),
    ]);
    w.postMessage({ code, language, timeoutMs });
    return done;
  };
}

export function terminateSandbox(): void {
  if (worker) {
    worker.terminate();
    worker = null;
  }
}
