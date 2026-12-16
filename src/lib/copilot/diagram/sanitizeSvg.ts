/**
 * Strict SVG sanitizer (AI Co-Pilot v2 Stage 4): model-supplied SVG is
 * untrusted. Pure string transform (no DOM needed — unit-testable in
 * node): allowlisted tags/attributes only, scripts/event handlers/
 * external references stripped, local fragment references (`url(#id)`,
 * `href="#id"`) preserved. Returns null when nothing usable remains.
 */

const ALLOWED_TAGS = new Set([
  "svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon",
  "text", "tspan", "defs", "title", "desc", "clipPath", "mask", "pattern",
  "linearGradient", "radialGradient", "stop", "marker", "symbol", "view",
]);

const ALLOWED_ATTRS = new Set([
  "d", "cx", "cy", "r", "rx", "ry", "x", "y", "x1", "x2", "y1", "y2", "width", "height",
  "points", "transform", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "stroke-dasharray", "opacity", "fill-opacity", "stroke-opacity", "fill-rule", "clip-rule",
  "text-anchor", "font-size", "font-family", "font-weight", "viewBox", "preserveAspectRatio",
  "xmlns", "id", "gradientUnits", "gradientTransform", "offset", "stop-color", "stop-opacity",
  "patternUnits", "patternTransform", "markerWidth", "markerHeight", "refX", "refY", "orient",
  "clipPathUnits", "maskUnits", "maskContentUnits", "xlink:href", "href", "marker-start",
  "marker-mid", "marker-end", "pathLength", "dx", "dy", "rotate", "textLength", "lengthAdjust",
]);

const DANGEROUS_TAGS = new Set([
  "script", "foreignobject", "iframe", "embed", "object", "audio", "video", "image",
  "a", "use", "style", "link", "meta", "base", "form", "input", "button", "animate",
  "set", "handler", "listener",
]);

function isLocalRef(value: string): boolean {
  const v = value.trim();
  return v.startsWith("url(#") || v.startsWith("#");
}

function safeAttrValue(name: string, value: string): string | null {
  const lower = name.toLowerCase();
  if (lower.startsWith("on")) return null;
  if (!ALLOWED_ATTRS.has(name) && !ALLOWED_ATTRS.has(lower)) return null;
  const v = value.trim();
  if (/javascript:|vbscript:|data\s*:/i.test(v)) return null;
  if (/expression\s*\(/i.test(v)) return null;
  if (/url\s*\(/i.test(v) && !isLocalRef(v)) return null;
  if ((lower === "href" || lower === "xlink:href") && !v.startsWith("#")) return null;
  if (lower === "style") return null;
  return value;
}

const TAG_RE = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[^\s<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s<>]+))?)*)\s*(\/?)>/g;
const ATTR_RE = /([^\s<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s<>]+)))?/g;

export function sanitizeSvg(input: string): string | null {
  if (!input || input.length > 60000) return null;
  // Kill XML bombs / doctypes outright.
  if (/<!ENTITY|<!DOCTYPE|<!\[CDATA\[/i.test(input)) return null;

  const out: string[] = [];
  let sawSvg = false;
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  const pushText = (t: string) => {
    // Text nodes: keep, but strip any stray "<" that isn't a tag we parsed.
    out.push(t.replace(/</g, "&lt;"));
  };

  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(input)) !== null) {
    if (m.index > lastIndex) pushText(input.slice(lastIndex, m.index));
    lastIndex = TAG_RE.lastIndex;
    const closing = m[1] === "/";
    const rawTag = m[2];
    const tag = rawTag.toLowerCase();
    const canonical = rawTag === "clipPath" ? "clipPath" : tag === "lineargradient" ? "linearGradient" : tag === "radialgradient" ? "radialGradient" : tag;

    if (DANGEROUS_TAGS.has(tag)) {
      // Drop the tag; for container tags also drop to their close tag.
      if (!closing && m[4] !== "/" && tag !== "link" && tag !== "meta" && tag !== "base" && tag !== "use" && tag !== "image") {
        const closeRe = new RegExp(`</${tag}\\s*>`, "i");
        const rest = input.slice(TAG_RE.lastIndex);
        const cm = closeRe.exec(rest);
        if (cm) {
          TAG_RE.lastIndex = TAG_RE.lastIndex + cm.index + cm[0].length;
          lastIndex = TAG_RE.lastIndex;
        }
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag) && !ALLOWED_TAGS.has(canonical)) continue;
    if (tag === "svg") sawSvg = true;
    if (closing) {
      out.push(`</${canonical}>`);
      continue;
    }
    const attrs: string[] = [];
    ATTR_RE.lastIndex = 0;
    let am: RegExpExecArray | null;
    while ((am = ATTR_RE.exec(m[3] ?? "")) !== null) {
      const value = am[2] ?? am[3] ?? am[4] ?? "";
      const safe = safeAttrValue(am[1], value);
      if (safe != null) {
        const needsQuote = /[\s"']/.test(safe);
        attrs.push(needsQuote ? `${am[1]}="${safe.replace(/"/g, "&quot;")}"` : `${am[1]}="${safe}"`);
      }
    }
    out.push(m[4] === "/" ? `<${canonical}${attrs.length ? " " + attrs.join(" ") : ""}/>` : `<${canonical}${attrs.length ? " " + attrs.join(" ") : ""}>`);
  }
  if (lastIndex < input.length) pushText(input.slice(lastIndex));
  if (!sawSvg) return null;
  const cleaned = out.join("");
  if (!/<svg[\s>]/.test(cleaned)) return null;
  // An svg with no drawable content (e.g. everything was stripped) is a reject, not an empty picture.
  if (!/<(path|circle|ellipse|rect|line|polyline|polygon|text|tspan)[\s/>]/.test(cleaned)) return null;
  return cleaned;
}
