/**
 * Canvas formula elements (AI Co-Pilot v2 Stage 4): LaTeX → MathML-free
 * SVG via mathjax-full (lazy import — bundle cost only when a formula is
 * drawn), embedded as an Excalidraw image element whose file rides along
 * in ProposedChange.files. `customData:{latex, kind:"formula"}` makes it
 * editable/searchable: the scene graph reads customData.latex (Stage 3
 * perception), and canvas JSON persists verbatim through save/backup.
 * The renderer is injectable so tests never load MathJax fonts.
 */
import { imageSkeleton, nextUid, type AnyEl } from "@/lib/canvasElements";

export type FormulaRenderResult = { svg: string; width: number; height: number };
export type FormulaRenderer = (latex: string) => Promise<FormulaRenderResult>;

let cachedRenderer: Promise<FormulaRenderer> | null = null;

async function loadMathjaxRenderer(): Promise<FormulaRenderer> {
  // mathjax-full v3 direct-module API: the `mathjax` singleton + liteAdaptor.
  const failed: string[] = [];
  const imp = async (name: string, load: () => Promise<unknown>): Promise<any> => {
    try {
      return await load();
    } catch (e) {
      failed.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };
  const mathjaxMod: any = await imp("mathjax", () => import("mathjax-full/js/mathjax.js"));
  const texMod: any = await imp("tex", () => import("mathjax-full/js/input/tex.js"));
  const svgMod: any = await imp("svg", () => import("mathjax-full/js/output/svg.js"));
  const adaptorMod: any = await imp("liteAdaptor", () => import("mathjax-full/js/adaptors/liteAdaptor.js"));
  const handlerMod: any = await imp("htmlHandler", () => import("mathjax-full/js/handlers/html.js"));
  const mathjax = mathjaxMod?.mathjax ?? mathjaxMod?.MathJax ?? mathjaxMod?.default?.mathjax ?? mathjaxMod?.default;
  const TeX = texMod?.TeX ?? texMod?.default?.TeX ?? texMod?.default;
  const SVG = svgMod?.SVG ?? svgMod?.default?.SVG ?? svgMod?.default;
  const liteAdaptor = adaptorMod?.liteAdaptor ?? adaptorMod?.default?.liteAdaptor ?? adaptorMod?.default;
  const RegisterHTMLHandler =
    handlerMod?.RegisterHTMLHandler ?? handlerMod?.default?.RegisterHTMLHandler ?? handlerMod?.default;
  if (!mathjax?.document || !TeX || !SVG || !liteAdaptor || !RegisterHTMLHandler) {
    throw new Error(
      `MathJax is unavailable in this build${failed.length ? ` (${failed.join("; ")})` : ""}.`,
    );
  }
  const adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  const tex = new TeX({ packages: ["base", "ams"] });
  const svgJax = new SVG({ fontCache: "local" });
  return async (latex: string) => {
    const doc = mathjax.document(`$$${latex}$$`, { InputJax: tex, OutputJax: svgJax });
    doc.render();
    const html = adaptor.outerHTML(doc.document.body) as string;
    const m = /<svg[\s\S]*?<\/svg>/.exec(html);
    if (!m) throw new Error("MathJax produced no SVG for that formula.");
    const svg = m[0];
    const wm = /width="([\d.]+)ex"/.exec(svg);
    const hm = /height="([\d.]+)ex"/.exec(svg);
    // 1ex ≈ 7.2px at base font; render at 2× for canvas readability.
    const width = Math.max(48, Math.round(parseFloat(wm?.[1] ?? "8") * 14.4));
    const height = Math.max(28, Math.round(parseFloat(hm?.[1] ?? "3") * 14.4));
    return { svg, width: Math.min(width, 1200), height: Math.min(height, 600) };
  };
}

export function defaultFormulaRenderer(): Promise<FormulaRenderer> {
  if (!cachedRenderer) {
    cachedRenderer = loadMathjaxRenderer().catch((e) => {
      cachedRenderer = null;
      throw e;
    });
  }
  return cachedRenderer;
}

export type FormulaElementResult = {
  elements: AnyEl[];
  files: Record<string, unknown>;
};

function svgToDataUrl(svg: string): string {
  return "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svg)));
}

/** Build image skeletons (+ BinaryFileData map) for a list of formulas. */
export async function formulaElements(
  latexList: string[],
  opts: { origin?: { x: number; y: number }; prefix?: string; render?: FormulaRenderer } = {},
): Promise<FormulaElementResult> {
  const render = opts.render ?? (await defaultFormulaRenderer());
  const prefix = opts.prefix ?? `fx-${nextUid()}`;
  const ox = opts.origin?.x ?? 0;
  const oy = opts.origin?.y ?? 0;
  const elements: AnyEl[] = [];
  const files: Record<string, unknown> = {};
  let y = oy;
  for (let i = 0; i < latexList.length; i++) {
    const latex = latexList[i];
    const { svg, width, height } = await render(latex);
    const fileId = `${prefix}-file-${i}`;
    files[fileId] = {
      mimeType: "image/svg+xml",
      id: fileId,
      dataURL: svgToDataUrl(svg),
      created: Date.now(),
    };
    elements.push(
      imageSkeleton(`${prefix}-el-${i}`, ox, y, width, height, fileId, {
        customData: { latex, kind: "formula" },
      }),
    );
    y += height + 24;
  }
  return { elements, files };
}
