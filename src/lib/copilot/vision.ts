/**
 * Canvas screenshots for vision models (AI Co-Pilot v2 Stage 3): scoped
 * element subsets, PNG export at capped resolution, tiling for very large
 * scopes, and a SHA-256 result cache keyed by subset identity. Export and
 * downscaling are injected so the selection/tiling/cache logic stays pure
 * and unit-testable; the App supplies the DOM implementations.
 */

export type CanvasScope =
  | { kind: "viewport" }
  | { kind: "selection" }
  | { kind: "board" }
  | { kind: "frame"; frameId: string };

export type ViewportState = { scrollX: number; scrollY: number; zoom: number; width: number; height: number };

export type BBox = { x: number; y: number; w: number; h: number };

type AnyEl = Record<string, any>;

export const MAX_LONG_SIDE = 1280;
export const TILE_THRESHOLD = 2560;
export const TILE_OVERLAP = 64;

export function elementBbox(el: AnyEl): BBox {
  const x = typeof el.x === "number" ? el.x : 0;
  const y = typeof el.y === "number" ? el.y : 0;
  const w = Math.max(0, typeof el.width === "number" ? el.width : 0);
  const h = Math.max(0, typeof el.height === "number" ? el.height : 0);
  return { x, y, w, h };
}

export function unionBbox(els: AnyEl[]): BBox | null {
  if (!els.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const el of els) {
    const b = elementBbox(el);
    x1 = Math.min(x1, b.x);
    y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w);
    y2 = Math.max(y2, b.y + b.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

function intersects(a: BBox, b: BBox): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** Frame + all descendants (children via frameId, recursively for nested frames). */
export function frameSubtree(elements: AnyEl[], frameId: string): AnyEl[] {
  const live = elements.filter((e) => e && !e.isDeleted);
  const byId = new Map(live.map((e) => [e.id, e] as const));
  const out: AnyEl[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const el = byId.get(id);
    if (!el) return;
    out.push(el);
    for (const child of live) {
      if (child.frameId === id) visit(child.id);
    }
  };
  visit(frameId);
  return out;
}

/** Visible world rectangle for the viewport scope. */
export function viewportRect(vp: ViewportState): BBox {
  const zoom = vp.zoom || 1;
  return { x: -vp.scrollX, y: -vp.scrollY, w: vp.width / zoom, h: vp.height / zoom };
}

export function subsetElements(
  elements: AnyEl[],
  scope: CanvasScope,
  vp: ViewportState,
  selectionIds: string[] = [],
): AnyEl[] {
  const live = elements.filter((e) => e && !e.isDeleted);
  switch (scope.kind) {
    case "board":
      return live;
    case "frame":
      return frameSubtree(live, scope.frameId);
    case "selection": {
      const sel = new Set(selectionIds);
      return live.filter((e) => sel.has(e.id));
    }
    case "viewport": {
      const rect = viewportRect(vp);
      return live.filter((e) => intersects(elementBbox(e), rect));
    }
  }
}

/** Grid of ≤tile-sized rects covering `bbox`, stepping by (tile - overlap). */
export function tileRects(bbox: BBox, tile = MAX_LONG_SIDE, overlap = TILE_OVERLAP): BBox[] {
  const step = Math.max(1, tile - overlap);
  const rects: BBox[] = [];
  for (let y = bbox.y; y < bbox.y + bbox.h; y += step) {
    for (let x = bbox.x; x < bbox.x + bbox.w; x += step) {
      rects.push({ x, y, w: Math.min(tile, bbox.x + bbox.w - x), h: Math.min(tile, bbox.y + bbox.h - y) });
    }
    if (bbox.h <= tile) break;
  }
  return rects;
}

/** Canonical identity of a subset: ids + versions + rounded geometry, z-ordered. */
export function canonicalSubsetKey(els: AnyEl[]): string {
  return JSON.stringify(
    els.map((e) => [e.id, e.version ?? 0, Math.round(e.x ?? 0), Math.round(e.y ?? 0), Math.round(e.width ?? 0), Math.round(e.height ?? 0)]),
  );
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type CanvasImageResult = {
  images: string[];
  tiles: number;
  cached: boolean;
  error?: string;
};

export type VisionDeps = {
  /** Export the given elements as a PNG data URL (any size). */
  exportPng: (elements: AnyEl[]) => Promise<string>;
  /** Downscale a PNG data URL so its long side is ≤ maxLongSide. */
  downscale: (dataUrl: string, maxLongSide: number) => Promise<string>;
  vision: boolean;
};

const cache = new Map<string, CanvasImageResult>();

export function clearCanvasImageCache(): void {
  cache.clear();
}

/**
 * Screenshot a scope. Very large scopes tile (count reported, never
 * silent). Results are cached by subset hash. Without a vision-capable
 * model this returns a plain error so the agent falls back to the scene
 * graph honestly.
 */
export async function getCanvasImage(
  scope: CanvasScope,
  scene: { elements: AnyEl[]; viewport: ViewportState; selectionIds?: string[] },
  deps: VisionDeps,
): Promise<CanvasImageResult> {
  if (!deps.vision) {
    return { images: [], tiles: 0, cached: false, error: "The active model is text-only and cannot view canvas images. Rely on the scene graph (describe_canvas) instead." };
  }
  const subset = subsetElements(scene.elements, scope, scene.viewport, scene.selectionIds ?? []);
  if (!subset.length) {
    return { images: [], tiles: 0, cached: false, error: "No canvas elements in that scope." };
  }
  const key = await sha256Hex(canonicalSubsetKey(subset));
  const hit = cache.get(key);
  if (hit) return { ...hit, cached: true };

  const bbox = unionBbox(subset);
  let result: CanvasImageResult;
  if (bbox && Math.max(bbox.w, bbox.h) > TILE_THRESHOLD) {
    const rects = tileRects(bbox);
    const images: string[] = [];
    for (const rect of rects) {
      const tileEls = subset.filter((e) => intersects(elementBbox(e), rect));
      if (!tileEls.length) continue;
      const png = await deps.exportPng(tileEls);
      images.push(await deps.downscale(png, MAX_LONG_SIDE));
    }
    result = { images, tiles: images.length, cached: false };
  } else {
    const png = await deps.exportPng(subset);
    result = { images: [await deps.downscale(png, MAX_LONG_SIDE)], tiles: 1, cached: false };
  }
  cache.set(key, result);
  return result;
}

/** DOM downscale via <canvas> (App/webview implementation). */
export async function domDownscale(dataUrl: string, maxLongSide: number): Promise<string> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not decode the canvas image."));
    img.src = dataUrl;
  });
  const scale = Math.min(1, maxLongSide / Math.max(img.width, img.height, 1));
  if (scale >= 1) return dataUrl;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return dataUrl;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/** Composite a transparent PNG onto white with padding (handwriting OCR readability). */
export async function compositeOnWhite(dataUrl: string, padding = 16): Promise<string> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not decode the ink image."));
    img.src = dataUrl;
  });
  const canvas = document.createElement("canvas");
  canvas.width = img.width + padding * 2;
  canvas.height = img.height + padding * 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) return dataUrl;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, padding, padding);
  return canvas.toDataURL("image/png");
}
