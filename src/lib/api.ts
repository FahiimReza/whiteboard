import { invoke } from "@tauri-apps/api/core";

export type Board = { id: number; name: string };
export type Settings = { ngl: number; threads: number; ctx: number };
export type SaveSettingsResult = { settings: Settings; restart_error: string | null };

export const api = {
  listBoards: () => invoke<Board[]>("list_boards"),
  createBoard: (name: string) => invoke<Board>("create_board", { name }),
  renameBoard: (id: number, name: string) => invoke<void>("rename_board", { id, name }),
  deleteBoard: (id: number) => invoke<void>("delete_board", { id }),
  getCanvas: (boardId: number) => invoke<string | null>("get_canvas", { boardId }),
  saveCanvas: (boardId: number, json: string) => invoke<void>("save_canvas", { boardId, json }),
  getNote: (boardId: number) => invoke<string>("get_note", { boardId }),
  saveNote: (boardId: number, content: string) => invoke<void>("save_note", { boardId, content }),
  search: (query: string) => invoke<[number, string][]>("search", { query }),
  modelExists: () => invoke<boolean>("model_exists"),
  downloadModel: () => invoke<void>("download_model"),
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<SaveSettingsResult>("save_settings", { settings }),
};
