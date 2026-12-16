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

/** One chat message as stored in a v2 backup (mirror of the v5 DB row). */
export type BackupChatMessage = {
  role: string;
  content: string;
  meta_json?: string | null;
  badge?: string | null;
};

/** One conversation in a v2 backup, matched to its board by name on import. */
export type BackupChat = {
  board_name: string;
  conversation: {
    title: string;
    mode: string;
    skill_id?: string | null;
    apply_mode: string;
    summary?: string | null;
    summary_upto_msg_id?: number | null;
  };
  messages: BackupChatMessage[];
};

/** One spaced-repetition card in a v2 backup (Stage 6; additive). */
export type BackupStudyCard = {
  front: string;
  back: string;
  citation: string;
  topic: string;
  due_at: number;
  interval_d: number;
  ease: number;
  reps: number;
};

export type BackupStudyTopic = { topic: string; misses: number };

/** Study cards + weak topics per board (v2, Stage 6), matched by board name. */
export type BackupStudy = {
  board_name: string;
  cards: BackupStudyCard[];
  topics: BackupStudyTopic[];
};

export type Backup = {
  app: "whiteboard";
  /** v1: boards+skills. v2 (AI Co-Pilot v2 Stage 2): additive `chats`. v1 files still parse. */
  version: 1 | 2;
  exported_at: string;
  boards: BackupBoard[];
  /** Custom AI skills (imported markdown skills) — additive, backward compatible. */
  skills?: BackupSkill[];
  /** Chat conversations per board (v2) — additive; absent in v1 files. */
  chats?: BackupChat[];
  /** Study cards/topics per board (v2, Stage 6) — additive; absent in older files. */
  study?: BackupStudy[];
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

const BackupChatMessageSchema = z.object({
  role: z.string(),
  content: z.string(),
  meta_json: z.string().nullable().optional(),
  badge: z.string().nullable().optional(),
});

const BackupChatSchema = z.object({
  board_name: z.string(),
  conversation: z.object({
    title: z.string().default("New chat"),
    mode: z.string().default("do"),
    skill_id: z.string().nullable().optional(),
    apply_mode: z.string().default("ask"),
    summary: z.string().nullable().optional(),
    summary_upto_msg_id: z.number().nullable().optional(),
  }),
  messages: z.array(BackupChatMessageSchema).default([]),
});

const BackupStudyCardSchema = z.object({
  front: z.string(),
  back: z.string().default(""),
  citation: z.string().default(""),
  topic: z.string().default("General"),
  due_at: z.number().default(0),
  interval_d: z.number().default(0),
  ease: z.number().default(2.5),
  reps: z.number().default(0),
});

const BackupStudySchema = z.object({
  board_name: z.string(),
  cards: z.array(BackupStudyCardSchema).default([]),
  topics: z.array(z.object({ topic: z.string(), misses: z.number().default(0) })).default([]),
});

const BackupSchema = z.object({
  app: z.literal("whiteboard"),
  version: z.union([z.literal(1), z.literal(2)]),
  exported_at: z.string(),
  boards: z.array(BackupBoardSchema),
  skills: z.array(BackupSkillSchema).default([]),
  chats: z.array(BackupChatSchema).default([]),
  study: z.array(BackupStudySchema).default([]),
});

export function buildBackup(boards: BackupBoard[], exportedAt = new Date().toISOString(), skills: BackupSkill[] = [], chats: BackupChat[] = [], study: BackupStudy[] = []): Backup {
  return { app: "whiteboard", version: 2, exported_at: exportedAt, boards, skills, chats, study };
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
