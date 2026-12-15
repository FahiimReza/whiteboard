/**
 * Wikilink graph (#12). Notes link to boards by name with `[[Board Name]]`
 * (case-insensitive, trimmed). Pure functions over note metadata — the
 * same shapes `list_note_texts` returns from Rust.
 */

export type NoteMeta = { board_id: number; name: string; content: string; tags?: string[] };

export function parseWikiLinks(content: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of content.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const name = m[1].trim();
    const key = name.toLowerCase();
    if (name && !seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

export function resolveBoardName(name: string, notes: NoteMeta[]): NoteMeta | null {
  const key = name.trim().toLowerCase();
  return notes.find((n) => n.name.trim().toLowerCase() === key) ?? null;
}

/** Boards the given note links out to (only those that exist). */
export function outgoingLinks(current: NoteMeta, notes: NoteMeta[]): NoteMeta[] {
  return parseWikiLinks(current.content)
    .map((name) => resolveBoardName(name, notes))
    .filter((n): n is NoteMeta => n != null && n.board_id !== current.board_id);
}

/** Link targets that do not exist yet (shown as "missing" in the panel). */
export function missingLinks(current: NoteMeta, notes: NoteMeta[]): string[] {
  return parseWikiLinks(current.content).filter((name) => !resolveBoardName(name, notes));
}

/** Boards whose notes link to `targetName` (the backlinks). */
export function backlinksTo(targetName: string, notes: NoteMeta[]): NoteMeta[] {
  const key = targetName.trim().toLowerCase();
  return notes.filter(
    (n) => n.name.trim().toLowerCase() !== key && parseWikiLinks(n.content).some((l) => l.toLowerCase() === key),
  );
}

export function extractHashtags(content: string): string[] {
  const out: string[] = [];
  for (const m of content.matchAll(/(?:^|\s)#([A-Za-z0-9][A-Za-z0-9_-]*)/g)) {
    const tag = m[1].toLowerCase();
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}
