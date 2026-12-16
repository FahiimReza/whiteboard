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
export type ModelSettings = {
  ctx?: number | null;
  ngl?: number | null;
  threads?: number | null;
  flash_attn?: string | null;
  temperature?: number | null;
  top_p?: number | null;
  top_k?: number | null;
  min_p?: number | null;
  presence_penalty?: number | null;
  thinking?: string | null;
  reasoning_budget?: number | null;
  mmproj_path?: string | null;
};
export type ModelTestResult = { status: string; detail: string; at: string };
export type ModelFileInfo = { name: string; role: string; size: number };
export type ModelListItem = {
  id: string;
  name: string;
  description: string;
  vision: boolean;
  downloaded: boolean;
  active: boolean;
  size_bytes: number;
  part_bytes: number;
  source_type: string;
  source_repo: string | null;
  license: string | null;
  ctx: number | null;
  quant: string | null;
  reasoning: boolean;
  disk_bytes: number;
  path: string;
  last_used: string | null;
  last_test: ModelTestResult | null;
  compat: boolean | null;
  compat_reason: string | null;
  settings: ModelSettings;
  files: ModelFileInfo[];
};
export type HardwareSnapshot = {
  ram_bytes: number;
  ram_free_bytes: number;
  logical_cores: number;
  gpu_name: string | null;
  gpu_vram_bytes: number | null;
};
export type RecommendedDefaults = { ngl: number; ctx: number; threads: number; note: string };
export type HfSearchHit = { id: string; downloads?: number | null; gated: boolean; pipeline_tag?: string | null };
export type HfFile = { name: string; size: number; sha256?: string | null };
export type HfRepo = { id: string; gated: boolean; license?: string | null; files: HfFile[] };
export type SaveSettingsResult = { settings: Settings; restart_error: string | null };
export type ChatConversation = {
  id: number;
  board_id: number;
  title: string;
  mode: string;
  skill_id: string | null;
  apply_mode: string;
  summary: string | null;
  summary_upto_msg_id: number | null;
  created_at: number;
  updated_at: number;
};
export type ChatMessage = {
  id: number;
  conversation_id: number;
  role: string;
  content: string;
  meta_json: string | null;
  badge: string | null;
  created_at: number;
};
export type InkTranscription = {
  group_hash: string;
  board_id: number;
  strokes_hash: string;
  text: string;
  latex: string | null;
  confidence: number | null;
  corrected_text: string | null;
  created_at: number;
  updated_at: number;
};
export type StudyCard = {
  id: number;
  board_id: number;
  front: string;
  back: string;
  citation: string;
  topic: string;
  due_at: number;
  interval_d: number;
  ease: number;
  reps: number;
  created_at: number;
  updated_at: number;
};
export type StudyCardInput = {
  front: string;
  back: string;
  citation: string;
  topic: string;
  due_at: number;
  interval_d: number;
  ease: number;
  reps: number;
};
export type StudyTopic = { board_id: number; topic: string; misses: number };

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
  renameModel: (id: string, name: string) => invoke<void>("rename_model", { id, name }),
  updateModelSettings: (id: string, newSettings: ModelSettings) =>
    invoke<void>("update_model_settings", { id, newSettings }),
  getHardware: () => invoke<HardwareSnapshot>("get_hardware"),
  recommendedDefaults: (id: string) => invoke<RecommendedDefaults>("recommended_defaults", { id }),
  cancelDownload: () => invoke<void>("cancel_download"),
  setHfToken: (token: string) => invoke<void>("set_hf_token", { token }),
  hasHfToken: () => invoke<boolean>("has_hf_token"),
  clearHfToken: () => invoke<void>("clear_hf_token"),
  hfSearch: (query: string) => invoke<HfSearchHit[]>("hf_search", { query }),
  hfRepoFiles: (repo: string) => invoke<HfRepo>("hf_repo_files", { repo }),
  hfDownloadPack: (args: { repo: string; name: string; license: string | null; files: { name: string; size: number; sha256: string | null }[] }) =>
    invoke<string>("hf_download_pack", args),
  importLocalModel: (modelPath: string, mmprojPath: string | null) =>
    invoke<string>("import_local_model", { modelPath, mmprojPath }),
  runCoherenceTest: () => invoke<ModelTestResult>("run_coherence_test"),
  getSettings: () => invoke<Settings>("get_settings"),
  dbLocked: () => invoke<boolean>("db_locked"),
  unlockDatabase: (passphrase: string) => invoke<void>("unlock_database", { passphrase }),
  setEncryption: (passphrase: string) => invoke<Settings>("set_encryption", { passphrase }),
  disableEncryption: (passphrase: string) => invoke<Settings>("disable_encryption", { passphrase }),
  saveSettings: (settings: Settings) => invoke<SaveSettingsResult>("save_settings", { settings }),
  setTheme: (theme: string) => invoke<string>("set_theme", { theme }),
  listConversations: (boardId: number) => invoke<ChatConversation[]>("list_conversations", { boardId }),
  createConversation: (args: { boardId: number; title: string; mode: string; skillId: string | null; applyMode: string }) =>
    invoke<ChatConversation>("create_conversation", {
      boardId: args.boardId,
      title: args.title,
      mode: args.mode,
      skillId: args.skillId,
      applyMode: args.applyMode,
    }),
  getMessages: (conversationId: number) => invoke<ChatMessage[]>("get_messages", { conversationId }),
  appendMessage: (args: { conversationId: number; role: string; content: string; metaJson?: string | null; badge?: string | null }) =>
    invoke<ChatMessage>("append_message", {
      conversationId: args.conversationId,
      role: args.role,
      content: args.content,
      metaJson: args.metaJson ?? null,
      badge: args.badge ?? null,
    }),
  updateConversation: (args: { id: number; title: string; mode: string; skillId: string | null; applyMode: string }) =>
    invoke<ChatConversation>("update_conversation", {
      id: args.id,
      title: args.title,
      mode: args.mode,
      skillId: args.skillId,
      applyMode: args.applyMode,
    }),
  setConversationSummary: (id: number, summary: string | null, summaryUptoMsgId: number | null) =>
    invoke<void>("set_conversation_summary", { id, summary, summaryUptoMsgId }),
  updateMessageMeta: (messageId: number, metaJson: string | null, badge: string | null) =>
    invoke<ChatMessage>("update_message_meta", { messageId, metaJson, badge }),
  clearConversationHistory: (id: number) => invoke<void>("clear_conversation_history", { id }),
  deleteConversation: (id: number) => invoke<void>("delete_conversation", { id }),
  getInkTranscriptions: (boardId: number) => invoke<InkTranscription[]>("get_ink_transcriptions", { boardId }),
  saveInkTranscription: (args: { groupHash: string; boardId: number; strokesHash: string; text: string; latex: string | null; confidence: number | null }) =>
    invoke<InkTranscription>("save_ink_transcription", {
      groupHash: args.groupHash,
      boardId: args.boardId,
      strokesHash: args.strokesHash,
      text: args.text,
      latex: args.latex,
      confidence: args.confidence,
    }),
  correctInkTranscription: (groupHash: string, correctedText: string) =>
    invoke<InkTranscription>("correct_ink_transcription", { groupHash, correctedText }),
  listStudyCards: (boardId: number) => invoke<StudyCard[]>("get_study_cards", { boardId }),
  listDueCards: (boardId: number, nowTs: number) => invoke<StudyCard[]>("get_due_cards", { boardId, nowTs }),
  saveStudyCards: (boardId: number, cards: StudyCardInput[]) =>
    invoke<number>("save_study_cards", { boardId, cards }),
  updateStudyCardSchedule: (args: { boardId: number; front: string; dueAt: number; intervalD: number; ease: number; reps: number }) =>
    invoke<StudyCard>("update_study_card_schedule", {
      boardId: args.boardId,
      front: args.front,
      dueAt: args.dueAt,
      intervalD: args.intervalD,
      ease: args.ease,
      reps: args.reps,
    }),
  getStudyTopics: (boardId: number) => invoke<StudyTopic[]>("get_study_topics", { boardId }),
  saveStudyTopics: (boardId: number, topics: { topic: string; misses: number }[]) =>
    invoke<void>("save_study_topics", { boardId, topics }),
  recordTopicMiss: (boardId: number, topic: string) =>
    invoke<StudyTopic>("record_topic_miss", { boardId, topic }),
};
