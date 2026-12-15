import { invoke } from "@tauri-apps/api/core";

export type Board = { id: number; name: string; tags?: string[]; deleted_at?: number | null };
export type SearchHit = { board_id: number; name: string; snippet: string };
export type NoteText = { board_id: number; name: string; content: string; tags: string[] };
export type HistoryEntry = { id: number; board_id: number; created_at: number; label: string; canvas_bytes: number; note_chars: number };
export type HistorySnapshot = { id: number; board_id: number; created_at: number; label: string; canvas_json: string; note_text: string };
export type HistoryStats = { snapshots: number; total_bytes: number };
export type PruneResult = { deleted: number; freed_bytes: number };
export type LinkOut = { raw_name: string; target_id: number | null; target_name: string | null };
export type LinkedFrom = { board_id: number; name: string };
export type BoardLinks = { out: LinkOut[]; incoming: LinkedFrom[] };
export type Settings = {
  ngl: number;
  threads: number;
  ctx: number;
  theme: string;
  data_dir: string | null;
  enc_salt?: string | null;
  enc_verifier?: string | null;
  active_model?: string;
};
export type ModelInfo = { path: string; exists: boolean; verified: boolean; file: string; part_bytes: number; id: string; vision: boolean };
export type ModelListItem = {
  id: string;
  name: string;
  description: string;
  vision: boolean;
  downloaded: boolean;
  active: boolean;
  size_bytes: number;
  part_bytes: number;
};
export type SaveSettingsResult = { settings: Settings; restart_error: string | null };

export const api = {
  listBoards: () => invoke<Board[]>("list_boards"),
  createBoard: (name: string) => invoke<Board>("create_board", { name }),
  renameBoard: (id: number, name: string) => invoke<void>("rename_board", { id, name }),
  deleteBoard: (id: number) => invoke<void>("delete_board", { id }),
  trashBoard: (id: number) => invoke<void>("trash_board", { id }),
  restoreBoard: (id: number) => invoke<void>("restore_board", { id }),
  listTrash: () => invoke<Board[]>("list_trash"),
  setBoardTags: (id: number, tags: string[]) => invoke<string[]>("set_board_tags", { id, tags }),
  listNoteTexts: () => invoke<NoteText[]>("list_note_texts"),
  boardLinks: (boardId: number) => invoke<BoardLinks>("board_links", { boardId }),
  resolveWikilink: (sourceId: number, rawName: string) =>
    invoke<number | null>("resolve_wikilink", { sourceId, rawName }),
  createSnapshot: (boardId: number, label: string) => invoke<number>("create_snapshot", { boardId, label }),
  listHistory: (boardId: number) => invoke<HistoryEntry[]>("list_history", { boardId }),
  getHistory: (id: number) => invoke<HistorySnapshot>("get_history", { id }),
  restoreHistory: (id: number) => invoke<number>("restore_history", { id }),
  historyStats: () => invoke<HistoryStats>("history_stats"),
  pruneHistory: () => invoke<PruneResult>("prune_history"),
  getCanvas: (boardId: number) => invoke<string | null>("get_canvas", { boardId }),
  saveCanvas: (boardId: number, json: string) => invoke<void>("save_canvas", { boardId, json }),
  getNote: (boardId: number) => invoke<string>("get_note", { boardId }),
  saveNote: (boardId: number, content: string) => invoke<void>("save_note", { boardId, content }),
  search: (query: string) => invoke<SearchHit[]>("search", { query }),
  modelExists: () => invoke<boolean>("model_exists"),
  modelInfo: () => invoke<ModelInfo>("model_info"),
  listModels: () => invoke<ModelListItem[]>("list_models"),
  downloadModel: (id: string) => invoke<void>("download_model", { id }),
  deleteModel: (id: string) => invoke<void>("delete_model", { id }),
  setActiveModel: (id: string) => invoke<SaveSettingsResult>("set_active_model", { id }),
  getSettings: () => invoke<Settings>("get_settings"),
  dbLocked: () => invoke<boolean>("db_locked"),
  unlockDatabase: (passphrase: string) => invoke<void>("unlock_database", { passphrase }),
  setEncryption: (passphrase: string) => invoke<Settings>("set_encryption", { passphrase }),
  disableEncryption: (passphrase: string) => invoke<Settings>("disable_encryption", { passphrase }),
  saveSettings: (settings: Settings) => invoke<SaveSettingsResult>("save_settings", { settings }),
  setTheme: (theme: string) => invoke<string>("set_theme", { theme }),
};
