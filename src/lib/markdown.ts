/**
 * Markdown checklist toggling (#11). react-markdown renders GFM task-list
 * checkboxes in document order; toggling the n-th checkbox rewrites the
 * n-th `- [ ]`/`- [x]` line in the source. Pure + unit-tested.
 */

const CHECKLIST_RE = /^(\s*[-*+] \[(?: |x|X)\] )/;

export function countChecklists(source: string): number {
  return source.split("\n").filter((line) => CHECKLIST_RE.test(line)).length;
}

/** Set the state of the checklist item at `occurrence` (0-based). */
export function toggleCheckbox(source: string, occurrence: number, checked: boolean): string {
  let seen = -1;
  return source
    .split("\n")
    .map((line) => {
      const m = line.match(CHECKLIST_RE);
      if (!m) return line;
      seen += 1;
      if (seen !== occurrence) return line;
      return line.replace(/\[(?: |x|X)\]/, checked ? "[x]" : "[ ]");
    })
    .join("\n");
}

/** Rewrite `[[Board Name]]` wikilinks as markdown links to a `#board:` href
 * so the preview renderer can intercept clicks and navigate (#12). */
export function wikilinksToMarkdown(source: string): string {
  return source.replace(/\[\[([^\]\n]+)\]\]/g, (_m, name: string) => {
    const label = name.trim().replace(/\]/g, "");
    return `[${label}](#board:${encodeURIComponent(label)})`;
  });
}
