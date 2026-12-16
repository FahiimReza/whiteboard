// Shared drawing scorer for the Stage 7 live suite (used by run-live.mjs and its rescore mode).
// Stored proposals are DiagramSpec skeletons: labels live in `label.text` (not Excalidraw `text`)
// for shape-based kinds, while charts/plots also emit plain text elements.
const STRIP_KEYS = new Set(["kind", "title", "id", "from", "to", "shape", "chartType", "vertex", "a", "b", "expr", "svg", "latex", "start", "end", "progress", "xMin", "xMax", "yMin", "yMax"]);

export function collectLabels(spec) {
  const out = new Set();
  const walk = (v, k) => {
    if (typeof v === "string" && !STRIP_KEYS.has(k) && v.trim().length >= 2 && !v.startsWith("<")) out.add(v.trim());
    else if (Array.isArray(v)) v.forEach((x) => walk(x, k));
    else if (v && typeof v === "object") Object.entries(v).forEach(([kk, vv]) => walk(vv, kk));
  };
  walk(spec, "");
  return [...out];
}

function elemText(e) {
  return [e.text, e.originalText, typeof e.label === "string" ? e.label : e.label?.text, e.customData?.latex].filter(Boolean).join(" ");
}

function normExpr(s) {
  return (s || "").toLowerCase().replace(/²/g, "^2").replace(/³/g, "^3").replace(/−/g, "-").replace(/·/g, "*")
    .replace(/[\s*$\\{}]/g, "").replace(/times/g, "*");
}

function decodeFileData(f) {
  const url = f?.dataURL || f?.url || "";
  const comma = url.indexOf(",");
  if (comma < 0) return url;
  const head = url.slice(0, comma);
  const body = url.slice(comma + 1);
  if (head.includes(";base64")) {
    try { return Buffer.from(body, "base64").toString("utf8"); } catch { return ""; }
  }
  try { return decodeURIComponent(body); } catch { return body; }
}

export function scoreDrawing(spec, elements, files) {
  const texts = (elements || []).map(elemText).join("\n");
  const hay = texts.toLowerCase();
  const expectedArrows = (spec.edges || spec.relations || spec.messages || spec.segments || []).length;
  const arrows = (elements || []).filter((e) => e.type === "arrow" || e.startBinding || e.endBinding).length;
  let labels = collectLabels(spec);
  let coverage = null;
  if (spec.kind === "chart" && spec.chartType === "scatter") {
    const pts = spec.points || [];
    const marks = (elements || []).filter((e) => ["ellipse", "circle", "rectangle"].includes(e.type)).length;
    const coordHit = pts.flat().flatMap((p) => [String(p.x), String(p.y)]).filter((s) => hay.includes(s)).length;
    const pass = !!elements?.length && (marks >= pts.length || coordHit >= pts.length);
    return { pass, coverage: pass ? 1 : +(marks / Math.max(1, pts.length)).toFixed(2), arrowRatio: null, detail: `scatter marks=${marks}/${pts.length} coordHits=${coordHit} els=${elements?.length || 0}` };
  }
  if (spec.kind === "chart") labels = [...(spec.labels || []), ...(spec.values || []).map(String)];
  if (spec.kind === "plot") {
    const f = (spec.functions || [])[0] || {};
    const labelHit = f.label ? normExpr(texts).includes(normExpr(f.label)) : false;
    const lines = (elements || []).filter((e) => ["line", "freedraw"].includes(e.type)).length;
    const pass = !!elements?.length && (labelHit || lines >= 15);
    return { pass, coverage: labelHit ? 1 : (lines >= 15 ? 0.8 : 0), arrowRatio: null, detail: `plot labelHit=${labelHit} lines=${lines} els=${elements?.length || 0}` };
  }
  if (spec.kind === "formula") {
    const ltx = (elements || []).map((e) => e.customData?.latex || elemText(e)).join(" ");
    const pass = /frac/.test(ltx) && /sqrt/.test(ltx);
    return { pass, coverage: pass ? 1 : 0, arrowRatio: null, detail: `latex=${ltx.slice(0, 120)}` };
  }
  if (spec.kind === "illustration") {
    const fileBlob = Object.values(files || {}).map(decodeFileData).join(" ");
    const hasSvg = /<svg/.test(fileBlob) && /polygon|rect/.test(fileBlob);
    const els = elements?.length || 0;
    return { pass: hasSvg || els >= 5, coverage: hasSvg ? 1 : 0.5, arrowRatio: null, detail: `svg=${hasSvg} els=${els}` };
  }
  if (spec.kind === "geometry") {
    const pointTexts = (elements || []).map((e) => elemText(e).trim()).filter(Boolean);
    const pts = Object.keys(spec.points || {}).filter((k) => pointTexts.includes(k)).length;
    const segs = (elements || []).filter((e) => ["line", "arrow"].includes(e.type)).length;
    const pass = pts >= 3 && segs >= 3;
    return { pass, coverage: pts / 3, arrowRatio: segs / Math.max(1, expectedArrows), detail: `points=${pts}/3 segments=${segs}` };
  }
  const found = labels.filter((L) => hay.includes(L.toLowerCase())).length;
  coverage = labels.length ? found / labels.length : 0;
  const arrowRatio = expectedArrows ? Math.min(1, arrows / expectedArrows) : null;
  const pass = !!elements?.length && coverage >= 0.5 && (arrowRatio == null || arrowRatio >= 0.5);
  return { pass, coverage: +coverage.toFixed(2), arrowRatio: arrowRatio == null ? null : +arrowRatio.toFixed(2), detail: `labels ${found}/${labels.length} arrows=${arrows}/${expectedArrows}` };
}
