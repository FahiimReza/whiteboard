import { z } from "zod";

/**
 * Backup format (#17): a single JSON document (also zipped with readable
 * per-board .md files). Canvas is stored exactly as persisted in SQLite
 * ({elements, files}) so embedded images survive a restore.
 */

export type BackupBoard = {
  name: string;
  tags: string[];
  canvas: { elements: unknown[]; files?: Record<string, unknown> } | null;
  note: string;
};

export type BackupSkill = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  examples: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type Backup = {
  app: "whiteboard";
  version: 1;
  exported_at: string;
  boards: BackupBoard[];
  /** Custom AI skills (imported markdown skills) — additive, backward compatible. */
  skills?: BackupSkill[];
};

const BackupBoardSchema = z.object({
  name: z.string().min(1),
  tags: z.array(z.string()).default([]),
  canvas: z
    .object({
      elements: z.array(z.unknown()),
      files: z.record(z.string(), z.unknown()).optional(),
    })
    .nullable(),
  note: z.string(),
});

const BackupSkillSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(""),
  instructions: z.string().default(""),
  examples: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
  createdAt: z.string().default(""),
  updatedAt: z.string().default(""),
});

const BackupSchema = z.object({
  app: z.literal("whiteboard"),
  version: z.literal(1),
  exported_at: z.string(),
  boards: z.array(BackupBoardSchema),
  skills: z.array(BackupSkillSchema).default([]),
});

export function buildBackup(boards: BackupBoard[], exportedAt = new Date().toISOString(), skills: BackupSkill[] = []): Backup {
  return { app: "whiteboard", version: 1, exported_at: exportedAt, boards, skills };
}

export function serializeBackup(backup: Backup): string {
  return JSON.stringify(backup, null, 2);
}

/** Parse + validate a backup JSON document. Throws with a readable message. */
export function parseBackup(json: string): Backup {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("That file is not valid JSON — expected a whiteboard backup (.json or .zip).");
  }
  const parsed = BackupSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Backup format not recognised: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
  }
  return parsed.data as Backup;
}

export function boardToMarkdown(board: Pick<BackupBoard, "name" | "tags" | "note">): string {
  const tagLine = board.tags.length ? `\n\nTags: ${board.tags.map((t) => `#${t}`).join(" ")}` : "";
  return `# ${board.name}${tagLine}\n\n${board.note}\n`;
}

/** Title from the first H1, else the filename; body is the text minus the H1 line. */
export function parseImportedMarkdown(text: string, filename: string): { title: string; body: string; tags: string[] } {
  const lines = text.split("\n");
  let title = filename.replace(/\.md$/i, "").trim() || "Imported note";
  let body = text;
  const h1 = lines.findIndex((l) => /^#\s+\S/.test(l));
  if (h1 >= 0) {
    title = lines[h1].replace(/^#\s+/, "").trim() || title;
    body = [...lines.slice(0, h1), ...lines.slice(h1 + 1)].join("\n").replace(/^\n+/, "");
  }
  const tags: string[] = [];
  for (const m of body.matchAll(/(?:^|\s)#([A-Za-z0-9][A-Za-z0-9_-]*)/g)) {
    const t = m[1].toLowerCase();
    if (!tags.includes(t)) tags.push(t);
  }
  return { title, body, tags };
}
