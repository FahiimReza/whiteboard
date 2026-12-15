/** Performance helpers (#30): synthetic 1000-element stress scene and timing. */

import { presentationSteps } from "./canvasElements";

export type AnyEl = Record<string, any>;

export function generateStressElements(count: number): AnyEl[] {
  const out: AnyEl[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      id: `perf-${i}`,
      type: i % 5 === 0 ? "ellipse" : "rectangle",
      x: (i % 40) * 120,
      y: Math.floor(i / 40) * 120,
      width: 90,
      height: 70,
      isDeleted: false,
    });
  }
  return out;
}

/** Time representative canvas-cost work over `count` elements, executed
 * `rounds` times: presentation-step computation (the same code presentation
 * mode runs) plus JSON serialization (the same code saving runs). Returns
 * milliseconds per round. The accumulated sink is returned via the timing
 * only insofar as the work cannot be optimized away. */
export function benchmarkSteps(count: number, rounds = 20): number {
  const elements = generateStressElements(count);
  const start = performance.now();
  let sink = 0;
  for (let r = 0; r < rounds; r++) {
    sink += presentationSteps(elements)[0].width;
    sink += JSON.stringify(elements).length;
  }
  const elapsed = performance.now() - start;
  void sink;
  return elapsed / rounds;
}

export function formatHeapMB(bytes: number | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "not exposed by this WebView";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
