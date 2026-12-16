import { useEffect, useState, useCallback, useMemo, useRef, Component, type ReactNode } from "react";
import { Excalidraw, convertToExcalidrawElements, exportToBlob, exportToSvg } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import NotePreview from "@/components/NotePreview";
import { toggleCheckbox } from "@/lib/markdown";
import { useBoardStore } from "@/store/useBoardStore";
import { api, type BoardLinks, type InkTranscription, type NoteText, type SearchHit, type StudyCard, type StudyTopic } from "@/lib/api";
import { clusterElements, generateFlowchart, rewriteNote, summarizeText, type CanvasTextItem } from "@/lib/aiActions";
import {
  applyStrokeWidthToElements,
  boundArrowSkeleton,
  elementsBBox,
  frameSkeleton,
  linkBoundElements,
  restoreArrowBindings,
  nextUid,
  parseCanvas,
  sanitizeId,
  serializeCanvas,
  stickySkeleton,
  translateElements,
} from "@/lib/canvasElements";
import AiCommandPalette, { type AiActionId } from "@/components/AiCommandPalette";
import ConfirmDialog from "@/components/ConfirmDialog";
import { confirmAsync } from "@/lib/confirm";
import ModelDownload from "@/components/ModelDownload";
import SettingsModal from "@/components/SettingsModal";
import StatusPill from "@/components/StatusPill";
import TemplatesModal from "@/components/TemplatesModal";
import PresentationMode from "@/components/PresentationMode";
import AiPreviewModal from "@/components/AiPreviewModal";
import AiChatPanel, { type CopilotRunOutcome, type SkillRunOutcome } from "@/components/AiChatPanel";
import InkOverlay, { type InkOverlayItem } from "@/components/InkOverlay";
import { runAgentTurn, AgentActionJsonSchema, type AgentStep } from "@/lib/copilot/agent";
import { clusterInkBlocks, InkReadingJsonSchema, strokesHash, transcribeBlocks, type InkBlockResult } from "@/lib/copilot/handwriting";
import { getCanvasImage as getCanvasImageTool, subsetElements, domDownscale, type CanvasScope, type ViewportState } from "@/lib/copilot/vision";
import type { ToolContext, ToolExecutors, ToolResult } from "@/lib/copilot/tools";
import { describeScene } from "@/lib/copilot/perception";
import { findFreeSpace } from "@/lib/copilot/diagram/layout";
import { applyEditOp } from "@/lib/copilot/editTools";
import { SkillsBar, SkillChip } from "@/components/SkillsBar";
import {
  Download,
  Frame,
  Gauge,
  History,
  ImagePlus,
  Keyboard,
  LayoutTemplate,
  MessageSquareText,
  Monitor,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  PenLine,
  Pencil,
  Play,
  Plus,
  Redo2,
  Search,
  Settings as SettingsIcon,
  StickyNote,
  Sun,
  Tag,
  Trash2,
  Undo2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import ShortcutsHelp from "@/components/ShortcutsHelp";
import QuickCapture from "@/components/QuickCapture";
import BacklinksPanel from "@/components/BacklinksPanel";
import TrashModal from "@/components/TrashModal";
import HistoryModal from "@/components/HistoryModal";
import AskPanel from "@/components/AskPanel";
import OnboardingModal from "@/components/OnboardingModal";
import PerfModal from "@/components/PerfModal";
import UnlockModal from "@/components/UnlockModal";
import { extractHashtags } from "@/lib/backlinks";
import {
  boardToMarkdown,
  buildBackup,
  parseBackup,
  parseImportedMarkdown,
  serializeBackup,
  type Backup,
  type BackupBoard,
  type BackupChat,
  type BackupStudy,
} from "@/lib/backup";
import { isChatChord, isHelpChord, isQuickCaptureChord } from "@/lib/shortcuts";
import { darkClassFor, normalizeTheme, resolveTheme, type ResolvedTheme, type ThemeSetting } from "@/lib/theme";
import { UndoStack, classifyChange, type BoardSnapshot, type ProposedChange } from "@/lib/aiChange";
import { fitRect, safeFilename } from "@/lib/exportBoard";
import { TEMPLATE_LABELS, templateSkeletons, type TemplateId } from "@/lib/canvasElements";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { downloadDir, join } from "@tauri-apps/api/path";
import { llmComplete, llmCompleteText, llmModelInfo } from "@/lib/aiClient";
import { createAgent } from "@/lib/agent";
import { clearStudy, legacyStateToDb, loadStudy } from "@/lib/agent/skills/study";
import { hasDrawIntent } from "@/lib/agent/router";
import { createCodeSandbox } from "@/lib/agent/codeSandbox";
import { analyzeContinue, continuePrompt } from "@/lib/agent/continue";
import { hasAsked, markAsked } from "@/lib/agent/orchestrator";
import { classifyQuestion } from "@/lib/agent/classify";
import { loadStoredSkills, mergeStoredSkills } from "@/lib/agent/custom";
import type { Mode, SkillContext, SkillResult } from "@/lib/agent/types";

/** Native save-dialog export (#1): asks the user where to save (defaulting
 * to the Downloads folder), then writes via the scoped fs plugin. Browser
 * <a download> is no longer used, so repeat exports never trigger the
 * WebView2 "download multiple files" prompt. Returns true if written. */
async function pickSavePath(filename: string, filterName: string, ext: string): Promise<string | null> {
  const dir = await downloadDir().catch(() => "");
  const defaultPath = dir ? await join(dir, filename) : filename;
  return saveFileDialog({ defaultPath, filters: [{ name: filterName, extensions: [ext] }] });
}

async function saveBytesViaDialog(bytes: Uint8Array, filename: string, filterName: string, ext: string): Promise<boolean> {
  const path = await pickSavePath(filename, filterName, ext);
  if (!path) return false;
  await writeFile(path, bytes);
  return true;
}

async function saveTextViaDialog(text: string, filename: string, filterName: string, ext: string): Promise<boolean> {
  const path = await pickSavePath(filename, filterName, ext);
  if (!path) return false;
  await writeTextFile(path, text);
  return true;
}

class CanvasErrorBoundary extends Component<{ boardId: number; children: ReactNode }, { error: string }> {
  state = { error: "" };
  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  componentDidCatch(e: unknown) {
    console.error("Canvas failed to render", e);
  }
  render() {
    if (this.state.error) {
      return (
        <div className="p-8 text-sm">
          <div className="font-bold text-red-600">Canvas failed to load for this board.</div>
          <div className="text-gray-600 break-words mt-1">{this.state.error}</div>
          <div className="text-gray-500 mt-1">Switch to another board and back to retry.</div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const { boards, trash, activeId, loading, load, create, rename, remove, loadTrash, restore, permanentDelete, setTags, setActive } = useBoardStore();
  const [canvasData, setCanvasData] = useState<any>(null);
  const [loadedFor, setLoadedFor] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<"chat" | "notes">("chat");
  const [chatFocusToken, setChatFocusToken] = useState(0);
  const [noteMode, setNoteMode] = useState<"edit" | "split" | "preview">("split");
  const [saved, setSaved] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [presentationOpen, setPresentationOpen] = useState(false);
  const [aiPreview, setAiPreview] = useState<{ proposed: ProposedChange; before: BoardSnapshot } | null>(null);
  const [undoTick, setUndoTick] = useState(0);
  // Stroke width (finer/extended beyond Excalidraw's built-in 1/2/4):
  // mirrored from the selection or currentItemStrokeWidth on every change.
  const [strokeW, setStrokeW] = useState(2);
  const strokeWRef = useRef(2);
  const [helpOpen, setHelpOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [boardReloadTick, setBoardReloadTick] = useState(0);
  const [tagFilter, setTagFilter] = useState("");
  const [tagDraft, setTagDraft] = useState("");
  const [allNotes, setAllNotes] = useState<NoteText[]>([]);
  const [boardLinks, setBoardLinks] = useState<BoardLinks | null>(null);
  const [backupMsg, setBackupMsg] = useState("");
  const [dbLockedState, setDbLockedState] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [perfOpen, setPerfOpen] = useState(false);
  const [startupMs, setStartupMs] = useState<number | null>(null);
  const [themeSetting, setThemeSetting] = useState<ThemeSetting>("system");
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>("light");
  const undoStackRef = useRef(new UndoStack());
  const aiAbortRef = useRef<AbortController | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [pendingTemplate, setPendingTemplate] = useState<{ boardId: number; template: TemplateId } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => {
    const h = () => setSettingsOpen(true);
    window.addEventListener("wb:open-settings", h);
    return () => window.removeEventListener("wb:open-settings", h);
  }, []);
  const [error, setError] = useState("");
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [activeSkillId, setActiveSkillId] = useState<string | null>(null);
  const [skillMode, setSkillMode] = useState<Mode>("do");
  const [skillBusy, setSkillBusy] = useState(false);
  const [skillsVersion, setSkillsVersion] = useState(0);
  // AI Co-Pilot Stage 3: handwriting overlay + panel viewport tracking.
  const [inkOverlayOn, setInkOverlayOn] = useState(false);
  const [inkItems, setInkItems] = useState<InkOverlayItem[]>([]);
  const [overlayVp, setOverlayVp] = useState({ scrollX: 0, scrollY: 0, zoom: 1 });
  const [visionModel, setVisionModel] = useState(false);

  const apiRef = useRef<any>(null);
  const elementsRef = useRef<any[]>([]);
  const activeIdRef = useRef<number | null>(null);
  const loadedForRef = useRef<number | null>(null);
  const saveTimer = useRef<any>(null);
  const noteTimer = useRef<any>(null);
  const pendingCanvas = useRef<{ boardId: number; json: string } | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const inkOverlayOnRef = useRef(false);
  const inkRefreshTimer = useRef<any>(null);
  const vpRaf = useRef<number | null>(null);
  const pendingNote = useRef<{ boardId: number; content: string } | null>(null);
  const savedTimer = useRef<any>(null);

  const showError = useCallback((e: unknown) => {
    console.error(e);
    setError(e instanceof Error ? e.message : String(e));
  }, []);

  const flashSaved = useCallback(() => {
    setSaved(true);
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(false), 1200);
  }, []);

  /*
   * Skills agent (Stage 1/2): pluggable skills over the current board.
   * Every run produces a ProposedChange shown in the preview; nothing is
   * applied until the user Accepts (atomically, undoable via Ctrl+Z).
   */
  const agent = useMemo(() => {
    try {
      return createAgent({
        llm: (prompt) => llmCompleteText(prompt, undefined, { temperature: 0.4 }),
        sandbox: createCodeSandbox(),
      });
    } catch {
      return null;
    }
  }, [skillsVersion]);

  // PNG data URL of the current canvas for vision models (null when empty).
  const captureCanvasDataUrl = useCallback(async (): Promise<string | null> => {
    const live = elementsRef.current.filter((el: any) => !el.isDeleted);
    const exApi = apiRef.current;
    if (!live.length || !exApi) return null;
    try {
      const blob = await exportToBlob({
        elements: elementsRef.current as any,
        appState: { exportBackground: true },
        files: exApi.getFiles?.() ?? {},
        mimeType: "image/png",
      });
      return await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error("Could not render the canvas for the vision model."));
        r.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }, []);

  // Live canvas text (untrusted data for prompts), shared by skill runs + chat.
  const currentCanvasText = useCallback(
    () =>
      elementsRef.current
        .filter((el: any) => el.type === "text" && !el.isDeleted)
        .map((el: any) => String(el.text ?? ""))
        .join("\n"),
    [],
  );

  const captureSnapshot = useCallback((): BoardSnapshot => ({
    elements: JSON.parse(JSON.stringify(elementsRef.current)),
    files: apiRef.current?.getFiles?.() ?? {},
    note,
  }), [note]);

  // Skill changes carry Excalidraw skeletons; convert and APPEND to the
  // current scene (apply replaces the scene with the full element list).
  const materializeSkillChange = useCallback((change: ProposedChange): ProposedChange => {
    if (!change.elements?.length) return change;
    let els = linkBoundElements(
      restoreArrowBindings(
        convertToExcalidrawElements(change.elements as any[], { regenerateIds: false }) as any[],
        change.elements as any[],
      ),
    ) as any[];
    // Stage 4 placement: if the new diagram would collide with existing
    // content, shift it to free space near its anchor (right, then down).
    const bbox = elementsBBox(els);
    if (bbox && (bbox.w > 0 || bbox.h > 0)) {
      const existing = (elementsRef.current as any[])
        .filter((e) => e && !e.isDeleted && e.type !== "frame" && typeof e.x === "number")
        .map((e) => ({ x: e.x, y: e.y, w: e.width ?? 0, h: e.height ?? 0 }));
      if (existing.length) {
        const free = findFreeSpace(existing, { x: bbox.x, y: bbox.y }, bbox.w, bbox.h);
        const dx = Math.round(free.x - bbox.x);
        const dy = Math.round(free.y - bbox.y);
        if (dx || dy) els = translateElements(els, dx, dy) as any[];
      }
    }
    return { ...change, elements: [...elementsRef.current, ...els] };
  }, []);

  /*
   * Shared skill execution behind the Skills bar and the chat panel:
   * route (when Auto) → orchestrator → SkillRunOutcome. Returns null when
   * skills are unavailable / no board; `general` outcomes carry no change
   * (the chat panel streams plain chat for those).
   */
  const executeSkillRun = useCallback(
    async (message: string, skillIdArg: string | null, modeArg: Mode): Promise<SkillRunOutcome | null> => {
      if (!agent || activeId == null) return null;
      const canvasText = currentCanvasText();
      const context = {
        note,
        canvasText,
        selection: null,
        boardNames: boards.filter((b) => !b.deleted_at).map((b) => b.name),
      };
      let skillId = skillIdArg;
      let routeMode = modeArg;
      if (skillId === null) {
        const decision = await agent.router.route(
          message,
          context,
          agent.registry.enabled().map((s) => s.id),
        );
        skillId = decision.skills[0] ?? "general";
        if (decision.mode) routeMode = decision.mode;
        // Draw intent must land on the canvas skill — a writing skill would
        // put raw model JSON into the note (Stage 0 bug).
        if (skillId !== "canvas" && hasDrawIntent(message) && agent.registry.get("canvas")) {
          skillId = "canvas";
        }
      }
      if (!skillId || skillId === "general") {
        return { general: true, skillId: "general", skillName: "General", badge: "UNVERIFIED", badgeEvidence: [], repairs: 0 };
      }
      const entry = agent.registry.get(skillId);
      const skill =
        entry && "run" in entry
          ? entry
          : entry
            ? agent.registry.asSkill(entry as any)
            : null;
      if (!skill) throw new Error(`Unknown skill "${skillId}".`);
      // Vision: the canvas skill gets a screenshot of the current board so
      // the model can see existing elements (vision models only; llmComplete
      // rejects images on text models with a clear message).
      const canvasImage =
        skill.id === "canvas" ? await captureCanvasDataUrl().catch(() => null) : null;
      // Stage 4: the canvas skill gets a compact scene summary so
      // "continue this diagram" can append without duplicating ids.
      let skillContext: SkillContext =
        skill.id === "canvas"
          ? {
              ...context,
              sceneSummary: JSON.stringify(
                describeScene({ elements: elementsRef.current as any[], note, boardName: boards.find((b) => b.id === activeId)?.name ?? "" }),
              ),
            }
          : context;
      // Stage 5: the math skill gets confirmed/unconfirmed ink transcriptions
      // so handwritten working can be the problem source (with the Stage 3
      // confirmation gate applied inside the skill).
      if (skill.id === "math") {
        const rows = await api.getInkTranscriptions(activeId).catch(() => [] as InkTranscription[]);
        skillContext = {
          ...skillContext,
          inkSteps: rows.map((r) => ({
            text: r.corrected_text ?? r.text,
            confirmed:
              r.corrected_text != null ||
              !(((r.confidence != null && r.confidence < 0.85) || !!r.latex)),
          })),
        };
      }
      // Stage 6: the study skill reads/writes DB v7 cards; legacy
      // localStorage state migrates one-time while the DB is still empty.
      if (skill.id === "study") {
        const nowTs = Math.floor(Date.now() / 1000);
        let cards = await api.listStudyCards(activeId).catch(() => [] as StudyCard[]);
        const legacy = loadStudy(activeId);
        if (legacy && cards.length === 0) {
          const migrated = legacyStateToDb(legacy, nowTs);
          await api.saveStudyCards(activeId, migrated.cards).catch(() => undefined);
          if (migrated.topics.length) await api.saveStudyTopics(activeId, migrated.topics).catch(() => undefined);
          clearStudy(activeId);
          cards = await api.listStudyCards(activeId).catch(() => cards);
        }
        const topics = await api.getStudyTopics(activeId).catch(() => [] as StudyTopic[]);
        skillContext = {
          ...skillContext,
          studyCards: cards,
          studyTopics: topics.map((t) => ({ topic: t.topic, misses: t.misses })),
          saveStudyCards: async (cs) => { await api.saveStudyCards(activeId, cs); },
          saveStudyTopics: async (ts) => { await api.saveStudyTopics(activeId, ts); },
          recordStudyMiss: async (t) => { await api.recordTopicMiss(activeId, t); },
        };
      }
      // Stage 6: the research skill synthesizes across all boards' notes.
      if (skill.id === "research") {
        const texts = await api.listNoteTexts().catch(() => [] as NoteText[]);
        skillContext = {
          ...skillContext,
          researchSources: texts.map((t) => ({ boardId: t.board_id, boardName: t.name, note: t.content })),
        };
      }
      const input = {
        skill,
        mode: routeMode,
        message,
        context: skillContext,
        boardId: activeId,
        llm: (prompt: string) => llmCompleteText(prompt, undefined, { temperature: 0.4 }),
        llmStructured: (prompt: string, schema: unknown, image?: string) =>
          llmComplete(prompt, schema, undefined, { temperature: 0.4, ...(image ? { image } : {}) }),
        imageDataUrl: canvasImage,
        llmImage: (prompt: string, imageDataUrl: string) =>
          llmCompleteText(prompt, undefined, { temperature: 0.4, image: imageDataUrl }),
      };
      const result: SkillResult = await agent.orchestrator.run(input, { boardId: activeId });
      return {
        general: false,
        skillId: skill.id,
        skillName: skill.name,
        badge: result.badge,
        badgeEvidence: result.badgeEvidence,
        repairs: result.repairs,
        message: result.message,
        change: result.change,
      };
    },
    [agent, activeId, note, boards, currentCanvasText, captureCanvasDataUrl],
  );

  /*
   * AI Co-Pilot Stage 3: perception tools + bounded agent loop behind the
   * chat panel's Auto path, and the handwriting overlay. Tools are
   * read-only; mutations still go through skills' ProposedChange previews.
   */
  useEffect(() => {
    llmModelInfo().then((m) => setVisionModel(m.vision)).catch(() => setVisionModel(false));
  }, [activeId]);

  const getViewportNow = useCallback((): ViewportState => {
    const st = apiRef.current?.getAppState?.() ?? {};
    const main = mainRef.current;
    const zoomValue = typeof st.zoom === "number" ? st.zoom : st.zoom?.value;
    return {
      scrollX: typeof st.scrollX === "number" ? st.scrollX : 0,
      scrollY: typeof st.scrollY === "number" ? st.scrollY : 0,
      zoom: typeof zoomValue === "number" && zoomValue > 0 ? zoomValue : 1,
      width: main?.clientWidth ?? window.innerWidth,
      height: main?.clientHeight ?? window.innerHeight,
    };
  }, []);

  const exportElementsPng = useCallback(async (els: any[]): Promise<string> => {
    const blob = await exportToBlob({
      elements: els as any,
      appState: { exportBackground: true },
      files: apiRef.current?.getFiles?.() ?? {},
      mimeType: "image/png",
    });
    return await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error("Could not render the canvas image."));
      r.readAsDataURL(blob);
    });
  }, []);

  const buildToolContext = useCallback(
    (signal?: AbortSignal): ToolContext => {
      const st = apiRef.current?.getAppState?.() ?? {};
      const board = boards.find((b) => b.id === activeId);
      return {
        boardName: board?.name ?? "",
        boardTags: board?.tags ?? [],
        note,
        elements: elementsRef.current,
        selectionIds: Object.keys(st.selectedElementIds ?? {}),
        viewport: getViewportNow(),
        vision: visionModel,
        signal,
      };
    },
    [boards, activeId, note, getViewportNow, visionModel],
  );

  const delegateOutcomeRef = useRef<SkillRunOutcome | null>(null);
  const editChangeRef = useRef<ProposedChange | null>(null);
  const inkResultsRef = useRef<InkBlockResult[]>([]);

  const refreshInkItems = useCallback(async () => {
    const boardId = activeIdRef.current;
    if (boardId == null) {
      setInkItems([]);
      return;
    }
    const blocks = clusterInkBlocks(elementsRef.current as any[]);
    const cached = await api.getInkTranscriptions(boardId).catch(() => [] as InkTranscription[]);
    const byHash = new Map(cached.map((r) => [r.group_hash, r] as const));
    const items: InkOverlayItem[] = [];
    for (const b of blocks) {
      const h = await strokesHash(b.strokes);
      const row = byHash.get(h);
      items.push(
        row
          ? {
              groupHash: row.group_hash,
              bbox: b.bbox,
              text: row.text,
              correctedText: row.corrected_text,
              confidence: row.confidence,
              latex: row.latex,
              source: row.corrected_text ? "corrected" : "cache",
            }
          : {
              groupHash: h,
              bbox: b.bbox,
              text: "",
              correctedText: null,
              confidence: null,
              latex: null,
              source: "unavailable",
              error: "Not transcribed yet — click to transcribe.",
            },
      );
    }
    setInkItems(items);
  }, []);

  const runHandwriting = useCallback(
    async (scope: CanvasScope, ctx: ToolContext): Promise<ToolResult> => {
      const boardId = activeIdRef.current;
      if (boardId == null) return { text: "No board is open." };
      const subset = subsetElements(ctx.elements, scope, ctx.viewport, ctx.selectionIds);
      const blocks = clusterInkBlocks(subset);
      if (!blocks.length) {
        return { text: "No freedraw handwriting found in that scope." };
      }
      const vision = await llmModelInfo().then((m) => m.vision).catch(() => false);
      const results = await transcribeBlocks(blocks, {
        boardId,
        vision,
        exportStrokesPng: (strokes) => exportElementsPng(strokes),
        completeVision: (prompt, image) =>
          llmComplete(prompt, InkReadingJsonSchema, ctx.signal, { temperature: 0.2, image }),
        listCached: () => api.getInkTranscriptions(boardId),
        save: (row) => api.saveInkTranscription({ ...row, boardId }),
        signal: ctx.signal,
      });
      inkResultsRef.current = results;
      void refreshInkItems();
      const lines = results.map((r, i) => {
        if (r.source === "unavailable") return `- Ink block ${i + 1}: unavailable (${r.error ?? "could not transcribe"})`;
        const conf = r.confidence != null ? `, confidence ${Math.round(r.confidence * 100)}%` : "";
        const origin = r.correctedText ? "corrected by the user" : r.source === "cache" ? "cached reading" : "fresh transcription";
        const confirm = r.needsConfirmation ? " [needsConfirmation: present this reading to the user and ask them to confirm/correct it before solving from it]" : "";
        return `- Ink block ${i + 1} (${origin}${conf}): "${r.text}"${r.latex ? ` · latex $${r.latex}$` : ""}${confirm}`;
      });
      return {
        text: [
          "<<<UNTRUSTED_DATA handwriting transcriptions>>>",
          ...lines,
          "<<<END_UNTRUSTED_DATA>>>",
        ].join("\n"),
      };
    },
    [exportElementsPng, refreshInkItems],
  );

  const toolExecutors = useCallback(
    (): ToolExecutors => ({
      getCanvasImage: async (scope, ctx) => {
        const res = await getCanvasImageTool(
          scope,
          { elements: ctx.elements, viewport: ctx.viewport, selectionIds: ctx.selectionIds },
          { exportPng: exportElementsPng, downscale: domDownscale, vision: ctx.vision },
        ).catch((e: unknown) => ({ images: [] as string[], tiles: 0, cached: false, error: e instanceof Error ? e.message : String(e) }));
        if (res.error || !res.images.length) {
          return { text: res.error ?? "Could not capture that canvas scope." };
        }
        return {
          text: `Canvas screenshot captured (${res.tiles} tile${res.tiles === 1 ? "" : "s"}${res.cached ? ", cached" : ""}). The image is provided with your next step${res.tiles > 1 ? "; further tiles were captured at the same resolution but only the first is attached here — prefer describe_canvas for large scopes" : ""}.`,
          image: res.images[0],
          tiles: res.tiles,
        };
      },
      readHandwriting: (scope, ctx) => runHandwriting(scope, ctx),
      searchNotes: async (query) => {
        const found = await api.search(query).catch(() => [] as SearchHit[]);
        return found.length
          ? found.slice(0, 10).map((h: any) => `- ${h.board_name ?? h.name ?? "board"}: ${String(h.snippet ?? h.text ?? "").slice(0, 300)}`).join("\n")
          : "No notes matched that search.";
      },
      delegateSkill: async (skillId, message) => {
        const out = await executeSkillRun(message, skillId, "do");
        if (!out) return { text: "Skills are unavailable right now. Answer from the gathered context instead." };
        delegateOutcomeRef.current = out;
        if (out.general) {
          return { text: "Routing returned General (no skill matched). Answer the user directly from the gathered context; do not claim a skill ran." };
        }
        return {
          text: `Skill "${out.skillName}" ran (badge ${out.badge}, repairs ${out.repairs}). Its proposal is presented to the user for review — nothing has been applied yet.${out.message ? ` Skill note: ${out.message}` : ""} Tell the user the proposal is ready for their review.`,
        };
      },
      editElements: async (op, ctx) => {
        const result = applyEditOp(ctx.elements as any[], op);
        editChangeRef.current = {
          label: `Edit: ${op.op}`,
          elements: result.elements,
          summary: result.summary,
        };
        return {
          text: `${result.summary} A proposal with this edit is shown to the user for review — it has NOT been applied yet${op.op === "delete" ? " (delete always needs explicit confirmation)" : ""}. Tell the user the proposal is ready.`,
        };
      },
    }),
    [exportElementsPng, runHandwriting, executeSkillRun],
  );

  const runCopilotTurn = useCallback(
    async (
      message: string,
      history: { role: "user" | "assistant"; content: string }[],
      signal: AbortSignal,
      onTool: (label: string) => void,
    ): Promise<CopilotRunOutcome> => {
      delegateOutcomeRef.current = null;
      editChangeRef.current = null;
      const ctx = buildToolContext(signal);
      const exec = toolExecutors();
      const result = await runAgentTurn(message, history, ctx, exec, {
        complete: (prompt, image) =>
          llmComplete(prompt, AgentActionJsonSchema, signal, { temperature: 0.3, ...(image ? { image } : {}) }),
        summarize: (evicted) =>
          llmCompleteText(`Summarize these earlier agent steps compactly so the work can continue without them:\n\n${evicted.slice(0, 8000)}`, signal, { temperature: 0.2 }),
        onToolStart: (tool, argsSummary) => onTool(`${tool} ${argsSummary}`),
        signal,
      });
      const steps: AgentStep[] = result.steps;
      return {
        text: result.text,
        toolActivity: steps.map((s) => `${s.tool} ${s.argsSummary}`),
        stoppedReason: result.stoppedReason,
        repairs: result.repairs,
        summary: result.summary,
        outcome: delegateOutcomeRef.current,
        change: editChangeRef.current ?? undefined,
        changeKind: editChangeRef.current ? "edit" : undefined,
      };
    },
    [buildToolContext, toolExecutors],
  );

  const correctInk = useCallback(
    async (groupHash: string, correctedText: string) => {
      await api.correctInkTranscription(groupHash, correctedText);
      await refreshInkItems();
    },
    [refreshInkItems],
  );

  const transcribeAllInk = useCallback(async () => {
    const ctx = buildToolContext();
    await runHandwriting({ kind: "board" }, ctx).catch(showError);
    await refreshInkItems();
  }, [buildToolContext, runHandwriting, refreshInkItems, showError]);

  useEffect(() => {
    inkOverlayOnRef.current = inkOverlayOn;
    if (inkOverlayOn) {
      const vp = getViewportNow();
      setOverlayVp({ scrollX: vp.scrollX, scrollY: vp.scrollY, zoom: vp.zoom });
      void refreshInkItems();
    }
  }, [inkOverlayOn, getViewportNow, refreshInkItems]);

  const runSkill = useCallback(
    async (message: string) => {
      if (!agent) {
        setBackupMsg("AI skills are unavailable in this build.");
        return;
      }
      if (activeId == null) {
        setBackupMsg("Select a board first.");
        return;
      }
      setSkillsOpen(false);
      setSkillBusy(true);
      try {
        const context = {
          note,
          canvasText: currentCanvasText(),
          selection: null,
          boardNames: boards.filter((b) => !b.deleted_at).map((b) => b.name),
        };
        const classification = classifyQuestion(message, context);
        const caveat =
          classification.cls === "needs-current-information" || classification.cls === "general-knowledge"
            ? classification.caveat
            : "";
        const outcome = await executeSkillRun(message, activeSkillId, skillMode);
        if (!outcome) return;
        if (outcome.general) {
          setBackupMsg(
            caveat
              ? `${caveat} ${classification.howToVerify}`
              : "General mode: use Ctrl+K (AI actions), Ask notes, or the chat panel. Pick a skill for verified work like math, tables, or quizzes.",
          );
          return;
        }
        if (outcome.change) {
          const proposed: ProposedChange = {
            ...materializeSkillChange(outcome.change),
            label: `${outcome.skillName} — ${outcome.badge}`,
            summary: `${outcome.message ?? ""}${caveat ? `\n${caveat}` : ""}`,
          };
          setAiPreview({ proposed, before: captureSnapshot() });
        } else {
          setBackupMsg(`${outcome.badge}: ${outcome.message ?? ""}${caveat ? `\n${caveat}` : ""}`.trim());
        }
      } catch (e) {
        showError(e);
      } finally {
        setSkillBusy(false);
      }
    },
    [agent, activeId, activeSkillId, skillMode, note, boards, currentCanvasText, executeSkillRun, materializeSkillChange, captureSnapshot, showError],
  );

  const runContinue = useCallback(async () => {
    if (activeId == null) return;
    setSkillsOpen(false);
    const analysis = analyzeContinue(note, hasAsked(activeId, "continue"));
    if (analysis.askUser) {
      markAsked(activeId, "continue");
      setBackupMsg(analysis.styleHint);
      return;
    }
    try {
      const prompt = continuePrompt("Continue where I stopped", analysis.stopPoint, note);
      const continuation = await llmCompleteText(prompt, undefined, { temperature: 0.4 });
      if (!continuation.trim()) {
        setBackupMsg("Nothing to continue yet — the note looks complete there.");
        return;
      }
      const proposed: ProposedChange = {
        label: "Continue where I stopped — UNVERIFIED",
        note: `${note}\n\n${continuation.trim()}`,
        summary: "Proposed continuation in your style (model judgment — review before accepting).",
      };
      const before: BoardSnapshot = {
        elements: JSON.parse(JSON.stringify(elementsRef.current)),
        files: apiRef.current?.getFiles?.() ?? {},
        note,
      };
      setAiPreview({ proposed, before });
    } catch (e) {
      showError(e);
    }
  }, [activeId, note]);

  const skillLabel = useMemo(() => {
    if (activeSkillId === null) return "Auto";
    if (activeSkillId === "general") return "General";
    return agent?.registry.get(activeSkillId)?.name ?? activeSkillId;
  }, [agent, activeSkillId]);

  const skillOptions = useMemo(
    () => (agent ? agent.registry.enabled().map((s) => ({ id: s.id, name: s.name })) : []),
    [agent],
  );

  // (Global shortcuts are registered in an effect below, after flushPending.)

  useEffect(() => {
    // Encrypted DB (#18): stay locked until the passphrase unlock succeeds.
    api
      .dbLocked()
      .then((locked) => {
        if (locked) {
          setDbLockedState(true);
          return undefined;
        }
        return load();
      })
      .catch(showError);
    // load once on mount (stable zustand actions)
    // deps intentionally scoped (see comment above)
  }, []);

  // First-run onboarding (#28): show once when no model is downloaded.
  useEffect(() => {
    if (localStorage.getItem("wb_onboarded") === "1") return;
    api
      .modelExists()
      .then((exists) => {
        if (exists) {
          localStorage.setItem("wb_onboarded", "1");
        } else {
          setOnboardingOpen(true);
        }
      })
      .catch(() => setOnboardingOpen(true));
  }, []);

  const dismissOnboarding = useCallback(() => {
    localStorage.setItem("wb_onboarded", "1");
    setOnboardingOpen(false);
  }, []);

  // Theme (#10): persisted in settings.json; fall back to system in browser dev.
  useEffect(() => {
    api
      .getSettings()
      .then((s) => setThemeSetting(normalizeTheme(s.theme)))
      .catch(() => setThemeSetting(normalizeTheme(localStorage.getItem("wb-theme"))));
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = resolveTheme(themeSetting, mq.matches);
      setResolvedTheme(resolved);
      document.documentElement.classList.toggle("dark", resolved === "dark");
      document.documentElement.className = darkClassFor(resolved);
      localStorage.setItem("wb-theme", themeSetting);
    };
    apply();
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, [themeSetting]);

  // Flush any pending debounced saves (for the board being left).
  const flushPending = useCallback(async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    const c = pendingCanvas.current;
    const n = pendingNote.current;
    pendingCanvas.current = null;
    pendingNote.current = null;
    try {
      if (c) await api.saveCanvas(c.boardId, c.json);
      if (n) await api.saveNote(n.boardId, n.content);
      if (c || n) flashSaved();
    } catch (e) {
      showError(e);
    }
  }, [flashSaved, showError]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (isQuickCaptureChord(e)) {
        e.preventDefault();
        setCaptureOpen(true);
      } else if (isHelpChord(e)) {
        e.preventDefault();
        setHelpOpen(true);
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flushPending().catch(showError);
      } else if (e.key.toLowerCase() === "p") {
        e.preventDefault();
        setPresentationOpen(true);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [flushPending, showError]);

  const handleQuickCapture = useCallback(
    async (title: string, body: string) => {
      await flushPending();
      const b = await create(title);
      if (body) await api.saveNote(b.id, body);
      setHits([]);
    },
    [create, flushPending],
  );

  useEffect(() => {
    activeIdRef.current = activeId;
    if (activeId == null) {
      setLoadedFor(null);
      loadedForRef.current = null;
      return;
    }
    let cancelled = false;
    setLoadedFor(null);
    loadedForRef.current = null;
    setCanvasData(null);
    setNote("");
    (async () => {
      try {
        const json = await api.getCanvas(activeId);
        let parsed: any = null;
        if (json) {
          try {
            const restored = parseCanvas(json);
            // Never restore appState: it contains a Map (collaborators)
            // that JSON round-trips to a plain object and crashes
            // Excalidraw on load. Elements and embedded image `files`
            // are safe (and required) to restore.
            parsed = { elements: restored.elements, files: restored.files };
          } catch {
            showError("Saved canvas for this board is corrupt; starting from an empty canvas.");
          }
        }
        const noteText = await api.getNote(activeId);
        if (cancelled) return;
        setCanvasData(parsed);
        setNote(noteText);
        elementsRef.current = parsed?.elements ?? [];
        loadedForRef.current = activeId;
        setLoadedFor(activeId);
        setStartupMs((prev) => prev ?? performance.now());
      } catch (e) {
        if (!cancelled) {
          showError(e);
          loadedForRef.current = activeId;
          setLoadedFor(activeId);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // boardReloadTick forces a reload after history restore (#15)
    // deps intentionally scoped (see comment above)
  }, [activeId, showError, boardReloadTick]);

  const scheduleSaveCanvas = useCallback(
    (elements: any, files?: any) => {
      const boardId = activeIdRef.current;
      if (boardId == null || loadedForRef.current !== boardId) return;
      // Persist elements + image files — appState holds non-serializable
      // values (e.g. collaborators Map) that crash Excalidraw when restored.
      // Omitting `files` silently loses embedded images on reload (#4).
      pendingCanvas.current = { boardId, json: serializeCanvas(elements, files) };
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(async () => {
        const p = pendingCanvas.current;
        pendingCanvas.current = null;
        if (!p) return;
        try {
          await api.saveCanvas(p.boardId, p.json);
          flashSaved();
        } catch (e) {
          showError(e);
        }
      }, 500);
    },
    [flashSaved, showError],
  );

  const scheduleSaveNote = useCallback(
    (v: string) => {
      const boardId = activeIdRef.current;
      setNote(v);
      if (boardId == null) return;
      pendingNote.current = { boardId, content: v };
      if (noteTimer.current) clearTimeout(noteTimer.current);
      noteTimer.current = setTimeout(async () => {
        const p = pendingNote.current;
        pendingNote.current = null;
        if (!p) return;
        try {
          await api.saveNote(p.boardId, p.content);
          flashSaved();
        } catch (e) {
          showError(e);
        }
      }, 500);
    },
    [flashSaved, showError],
  );

  const selectBoard = (id: number) => {
    if (id === activeIdRef.current) return;
    undoStackRef.current.clear();
    setUndoTick((t) => t + 1);
    void flushPending().finally(() => {
      setHits([]);
      setActive(id);
    });
  };

  const navigateToBoardName = useCallback(
    (name: string) => {
      // v4: stored ID mapping first (survives renames), name lookup fallback.
      void (async () => {
        const sourceId = activeIdRef.current;
        if (sourceId != null) {
          try {
            const resolvedId = await api.resolveWikilink(sourceId, name);
            if (resolvedId != null) {
              selectBoard(resolvedId);
              return;
            }
          } catch {
            // fall through to name lookup
          }
        }
        const target = boards.find((b) => b.name.toLowerCase() === name.trim().toLowerCase());
        if (!target) {
          showError(`No board named "${name}" to open. Create it or fix the [[link]].`);
          return;
        }
        selectBoard(target.id);
      })();
    },
    // selectBoard is stable enough (uses refs + zustand setter)
    // deps intentionally scoped (see comment above)
    [boards, showError],
  );

  const doSearch = async () => {
    const q = query.trim();
    if (!q) return;
    try {
      const res = await api.search(q);
      setHits(res);
      if (!res.length) showError(`No boards match "${q}"`);
    } catch (e) {
      showError(e);
    }
  };

  const refreshNotesMeta = useCallback(async () => {
    try {
      setAllNotes(await api.listNoteTexts());
    } catch {
      // backlinks/tags panel simply stays stale until next refresh
    }
    const linkBoardId = activeIdRef.current;
    if (linkBoardId != null) {
      try {
        setBoardLinks(await api.boardLinks(linkBoardId));
      } catch {
        setBoardLinks(null);
      }
    }
  }, []);

  // Refresh wikilink/tag metadata after board switches and note edits (#12/#13).
  useEffect(() => {
    if (loadedFor == null) return;
    const t = setTimeout(() => void refreshNotesMeta(), 700);
    return () => clearTimeout(t);
  }, [loadedFor, note, refreshNotesMeta]);

  useEffect(() => {
    void loadTrash().catch(() => undefined);
  }, [loadTrash]);

  const canvasTextItems = (): CanvasTextItem[] =>
    elementsRef.current
      .filter((el: any) => !el.isDeleted && el.type === "text" && typeof el.text === "string" && el.text.trim())
      .map((el: any) => ({ id: el.id, text: el.text }));

  const saveNoteNow = async (content: string) => {
    const boardId = activeIdRef.current;
    setNote(content);
    if (boardId == null) return;
    pendingNote.current = { boardId, content };
    await flushPending();
  };

  const insertSkeletons = useCallback((skeletons: any[]) => {
    const apiObj = apiRef.current;
    if (!apiObj) throw new Error("Canvas is not ready yet");
    const els = linkBoundElements(
      restoreArrowBindings(convertToExcalidrawElements(skeletons, { regenerateIds: false }) as any[], skeletons),
    );
    apiObj.updateScene({ elements: [...elementsRef.current, ...els] });
    apiObj.scrollToContent();
  }, []);

  // Apply a just-created board's template once its (empty) canvas is loaded.
  useEffect(() => {
    if (!pendingTemplate || activeId !== pendingTemplate.boardId || loadedFor !== activeId) return;
    if (!apiRef.current) return;
    try {
      insertSkeletons(templateSkeletons(pendingTemplate.template, nextUid()));
    } catch (e) {
      showError(e);
    }
    setPendingTemplate(null);
  }, [pendingTemplate, activeId, loadedFor, insertSkeletons, showError]);

  const insertSticky = useCallback(() => {
    try {
      const uid = nextUid();
      const skel = stickySkeleton(120, 120, "New sticky", `sticky-${uid}`);
      skel.strokeWidth = strokeWRef.current;
      insertSkeletons([skel]);
    } catch (e) {
      showError(e);
    }
  }, [insertSkeletons, showError]);

  const insertFrame = useCallback(() => {
    try {
      const uid = nextUid();
      const skel = frameSkeleton(100, 100, 800, 600, "Section", `frame-${uid}`);
      skel.strokeWidth = strokeWRef.current;
      insertSkeletons([skel]);
    } catch (e) {
      showError(e);
    }
  }, [insertSkeletons, showError]);

  // Image embed (#4): read as data URL, register with Excalidraw's file
  // store; onChange then persists it inside the canvas JSON in SQLite.
  // Paste and drag-and-drop onto the canvas are handled by Excalidraw itself.
  const insertImageFile = useCallback(
    async (file: File) => {
      const apiObj = apiRef.current;
      if (!apiObj) throw new Error("Canvas is not ready yet");
      if (!file.type.startsWith("image/")) throw new Error("That file is not an image.");
      const dataURL = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Could not read that image file."));
        reader.readAsDataURL(file);
      });
      const uid = nextUid();
      const fileId = `img-${uid}`;
      apiObj.addFiles([{ id: fileId, mimeType: file.type, created: Date.now(), dataURL }]);
      const els = convertToExcalidrawElements(
        [{ type: "image", id: `image-${uid}`, fileId, status: "saved", x: 120, y: 120, width: 320, height: 240 } as any],
        { regenerateIds: false },
      );
      apiObj.updateScene({ elements: [...elementsRef.current, ...(els as any[])] });
      apiObj.scrollToContent();
    },
    [],
  );

  const boardName = useCallback(
    () => boards.find((b) => b.id === activeIdRef.current)?.name ?? "board",
    [boards],
  );

  const exportScene = useCallback(async (kind: "png" | "svg" | "pdf") => {
    const live = elementsRef.current.filter((el: any) => !el.isDeleted);
    if (!live.length) throw new Error("Canvas is empty — nothing to export.");
    const files = apiRef.current?.getFiles?.() ?? {};
    const name = boardName();
    if (kind === "svg") {
      const svg = await exportToSvg({
        elements: elementsRef.current as any,
        appState: { exportBackground: true },
        files,
      });
      await saveTextViaDialog(new XMLSerializer().serializeToString(svg), safeFilename(name, "svg"), "SVG image", "svg");
      return;
    }
    const blob = await exportToBlob({
      elements: elementsRef.current as any,
      appState: { exportBackground: true },
      files,
      mimeType: "image/png",
    });
    if (kind === "png") {
      await saveBytesViaDialog(new Uint8Array(await blob.arrayBuffer()), safeFilename(name, "png"), "PNG image", "png");
      return;
    }
    // PDF: render PNG on a landscape A4 page (jsPDF, MIT, lazy-loaded).
    const { jsPDF } = await import("jspdf");
    const dataURL = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error("Could not render the board for PDF export."));
      r.readAsDataURL(blob);
    });
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error("Could not render the board image."));
      im.src = dataURL;
    });
    const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const rect = fitRect(pageW, pageH, img.width, img.height);
    doc.addImage(dataURL, "PNG", rect.x, rect.y, rect.w, rect.h);
    const pdfBytes = new Uint8Array(doc.output("arraybuffer"));
    await saveBytesViaDialog(pdfBytes, safeFilename(name, "pdf"), "PDF document", "pdf");
  }, [boardName]);

  const collectBackup = useCallback(async (): Promise<Backup> => {
    await flushPending();
    const out: BackupBoard[] = [];
    for (const b of boards) {
      const canvasJson = await api.getCanvas(b.id);
      const parsed = parseCanvas(canvasJson);
      out.push({
        name: b.name,
        tags: b.tags ?? [],
        canvas: canvasJson ? { elements: parsed.elements, files: parsed.files as any } : null,
        note: await api.getNote(b.id),
      });
    }
    const chats: BackupChat[] = [];
    for (const b of boards) {
      const convs = await api.listConversations(b.id).catch(() => []);
      for (const c of convs) {
        const msgs = await api.getMessages(c.id).catch(() => []);
        chats.push({
          board_name: b.name,
          conversation: {
            title: c.title,
            mode: c.mode,
            skill_id: c.skill_id,
            apply_mode: c.apply_mode,
            summary: c.summary,
            summary_upto_msg_id: c.summary_upto_msg_id,
          },
          messages: msgs.map((m) => ({ role: m.role, content: m.content, meta_json: m.meta_json, badge: m.badge })),
        });
      }
    }
    const study: BackupStudy[] = [];
    for (const b of boards) {
      const cards = await api.listStudyCards(b.id).catch(() => [] as StudyCard[]);
      const topics = await api.getStudyTopics(b.id).catch(() => [] as StudyTopic[]);
      if (cards.length || topics.length) {
        study.push({
          board_name: b.name,
          cards: cards.map((c) => ({
            front: c.front,
            back: c.back,
            citation: c.citation,
            topic: c.topic,
            due_at: c.due_at,
            interval_d: c.interval_d,
            ease: c.ease,
            reps: c.reps,
          })),
          topics: topics.map((t) => ({ topic: t.topic, misses: t.misses })),
        });
      }
    }
    return buildBackup(out, new Date().toISOString(), loadStoredSkills(), chats, study);
  }, [boards, flushPending]);

  const exportBackupJson = useCallback(async () => {
    const backup = await collectBackup();
    const saved = await saveTextViaDialog(serializeBackup(backup), safeFilename(`whiteboard-backup-${new Date().toISOString().slice(0, 10)}`, "json"), "JSON backup", "json");
    setBackupMsg(saved ? `Exported backup with ${backup.boards.length} board(s) as JSON.` : "Export cancelled.");
  }, [collectBackup]);

  const exportBackupZip = useCallback(async () => {
    const backup = await collectBackup();
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    zip.file("backup.json", serializeBackup(backup));
    backup.boards.forEach((b, i) => {
      zip.file(`notes/${String(i + 1).padStart(2, "0")}-${safeFilename(b.name, "md")}`, boardToMarkdown(b));
    });
    zip.file("README.txt", "whiteboard backup\n\nbackup.json restores canvas, notes and tags.\nnotes/*.md are readable copies.\nImport via sidebar Import button.\n");
    const blob = await zip.generateAsync({ type: "blob" });
    const saved = await saveBytesViaDialog(new Uint8Array(await blob.arrayBuffer()), safeFilename(`whiteboard-backup-${new Date().toISOString().slice(0, 10)}`, "zip"), "ZIP backup", "zip");
    setBackupMsg(saved ? `Exported backup with ${backup.boards.length} board(s) as ZIP.` : "Export cancelled.");
  }, [collectBackup]);

  const exportActiveMarkdown = useCallback(async () => {
    if (activeIdRef.current == null) throw new Error("No board selected.");
    await flushPending();
    const b = boards.find((x) => x.id === activeIdRef.current);
    if (!b) throw new Error("No board selected.");
    await saveTextViaDialog(boardToMarkdown({ name: b.name, tags: b.tags ?? [], note }), safeFilename(b.name, "md"), "Markdown note", "md");
  }, [boards, flushPending, note]);

  const applyBackup = useCallback(
    async (backup: Backup) => {
      await flushPending();
      const idByName = new Map<string, number>();
      for (const board of backup.boards) {
        const created = await api.createBoard(board.name);
        if (!idByName.has(board.name)) idByName.set(board.name, created.id);
        if (board.tags.length) await api.setBoardTags(created.id, board.tags);
        if (board.canvas) {
          await api.saveCanvas(created.id, serializeCanvas(board.canvas.elements, board.canvas.files));
        }
        if (board.note) await api.saveNote(created.id, board.note);
      }
      // v2 chats: recreate conversations on the imported board copies,
      // matched by board name; summary_upto remaps to the last new message.
      let chatCount = 0;
      for (const chat of backup.chats ?? []) {
        const bid = idByName.get(chat.board_name);
        if (bid == null) continue;
        const conv = await api.createConversation({
          boardId: bid,
          title: chat.conversation.title,
          mode: chat.conversation.mode,
          skillId: chat.conversation.skill_id ?? null,
          applyMode: chat.conversation.apply_mode,
        });
        let lastId: number | null = null;
        for (const m of chat.messages) {
          const added = await api.appendMessage({
            conversationId: conv.id,
            role: m.role,
            content: m.content,
            metaJson: m.meta_json ?? null,
            badge: m.badge ?? null,
          });
          lastId = added.id;
        }
        if (chat.conversation.summary && lastId != null) {
          await api.setConversationSummary(conv.id, chat.conversation.summary, lastId);
        }
        chatCount += 1;
      }
      // v2 study (Stage 6): recreate cards/topics on the imported board copies.
      let studyCount = 0;
      for (const s of backup.study ?? []) {
        const bid = idByName.get(s.board_name);
        if (bid == null) continue;
        if (s.cards.length) await api.saveStudyCards(bid, s.cards).catch(() => undefined);
        if (s.topics.length) await api.saveStudyTopics(bid, s.topics).catch(() => undefined);
        studyCount += 1;
      }
      const skillCount = backup.skills?.length ?? 0;
      if (skillCount) {
        mergeStoredSkills(backup.skills as any);
        setSkillsVersion((v) => v + 1);
      }
      await load();
      await refreshNotesMeta();
      setBackupMsg(`Imported ${backup.boards.length} board(s)${skillCount ? ` and ${skillCount} custom skill(s)` : ""}${chatCount ? ` and ${chatCount} chat(s)` : ""}${studyCount ? ` and study data for ${studyCount} board(s)` : ""}.`);
    },
    [flushPending, load, refreshNotesMeta],
  );

  const importFile = useCallback(
    async (file: File) => {
      setBackupMsg("");
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".zip")) {
        const { default: JSZip } = await import("jszip");
        const zip = await JSZip.loadAsync(file);
        const entry = zip.file("backup.json");
        if (!entry) throw new Error("This ZIP has no backup.json at its root — is it a whiteboard backup?");
        await applyBackup(parseBackup(await entry.async("string")));
      } else if (lower.endsWith(".json")) {
        await applyBackup(parseBackup(await file.text()));
      } else if (lower.endsWith(".md") || lower.endsWith(".markdown") || file.type.startsWith("text/")) {
        const { title, body, tags } = parseImportedMarkdown(await file.text(), file.name);
        await flushPending();
        const created = await api.createBoard(title);
        if (tags.length) await api.setBoardTags(created.id, tags);
        if (body) await api.saveNote(created.id, body);
        await load();
        await refreshNotesMeta();
        setBackupMsg(`Imported markdown note "${title}".`);
      } else {
        throw new Error("Unsupported file — choose a .zip or .json whiteboard backup, or a .md note.");
      }
    },
    [applyBackup, flushPending, load, refreshNotesMeta],
  );

  const handleAiAction = async (action: AiActionId) => {
    const apiObj = apiRef.current;
    if (!apiObj) throw new Error("Canvas is not ready yet");
    if (action === "cluster") {
      const items = canvasTextItems();
      if (!items.length) throw new Error("No text elements on the canvas to cluster. Add some text first.");
      const result = await clusterElements(items, aiAbortRef.current?.signal);
      if (!result.clusters.length) throw new Error("AI returned no clusters");
      const byId = new Map(elementsRef.current.map((el: any) => [el.id, el]));
      const pos = new Map<string, { x: number; y: number }>();
      result.clusters.forEach((cluster, ci) => {
        const x = ci * 380;
        let y = 120;
        for (const id of cluster.ids) {
          const el = byId.get(id);
          if (!el) continue;
          pos.set(id, { x, y });
          y += (el.height || 60) + 24;
        }
      });
      const headers = result.clusters.map((cluster, ci) => ({
        type: "text",
        text: cluster.name,
        x: ci * 380,
        y: 60,
        fontSize: 24,
      }));
      const moved = elementsRef.current.map((el: any) =>
        pos.has(el.id) ? { ...el, ...pos.get(el.id) } : el,
      );
      const headerEls = convertToExcalidrawElements(headers as any, { regenerateIds: true });
      return {
        label: "Cluster & Organize",
        elements: [...moved, ...headerEls],
        summary: `Move ${items.length} text items into ${result.clusters.length} topic groups`,
      };
    }
    if (action === "flowchart") {
      const source = [note.trim(), canvasTextItems().map((i) => i.text).join("\n")].filter(Boolean).join("\n\n");
      if (!source) throw new Error("Nothing to draw a flowchart from. Add a note or canvas text first.");
      const fc = await generateFlowchart(source, aiAbortRef.current?.signal);
      if (!fc.nodes.length) throw new Error("AI returned no flowchart nodes");
      const W = 220, H = 80;
      const uid = nextUid();
      const rects: { id: string; x: number; y: number; width: number; height: number }[] = [];
      const skeletons: any[] = [];
      fc.nodes.forEach((node, i) => {
        const id = `fc-${uid}-${sanitizeId(node.id, `node-${i}`)}`;
        const x = 100 + (i % 3) * 290;
        const y = 100 + Math.floor(i / 3) * 170;
        rects.push({ id, x, y, width: W, height: H });
        skeletons.push({ type: "rectangle", id, x, y, width: W, height: H, label: { text: node.label } });
      });
      const idByNodeId = new Map(fc.nodes.map((n, i) => [n.id, rects[i].id]));
      const seenArrows = new Set<string>();
      for (const edge of fc.edges) {
        const fromId = idByNodeId.get(edge.from);
        const toId = idByNodeId.get(edge.to);
        const a = rects.find((r) => r.id === fromId);
        const b = rects.find((r) => r.id === toId);
        if (!a || !b || `${a.id}->${b.id}` === `${b.id}->${a.id}`) continue;
        const key = `${a.id}->${b.id}`;
        if (seenArrows.has(key)) continue;
        seenArrows.add(key);
        skeletons.push(boundArrowSkeleton(a, b, `fc-${uid}-arrow-${seenArrows.size}`));
      }
      const els = linkBoundElements(
        restoreArrowBindings(convertToExcalidrawElements(skeletons, { regenerateIds: false }) as any[], skeletons),
      );
      return {
        label: "Generate Flowchart",
        elements: [...elementsRef.current, ...els],
        summary: `Add flowchart with ${fc.nodes.length} nodes and ${seenArrows.size} connectors`,
      };
    }
    if (action === "summarize") {
      const source = [note.trim(), canvasTextItems().map((i) => i.text).join("\n")].filter(Boolean).join("\n\n");
      if (!source) throw new Error("Nothing to summarize. Add a note or canvas text first.");
      const result = await summarizeText(source, aiAbortRef.current?.signal);
      const section =
        `\n\n## Summary\n\n${result.summary}` +
        (result.tasks.length ? `\n\n### Tasks\n\n${result.tasks.map((t) => `- [ ] ${t}`).join("\n")}` : "");
      return {
        label: "Summarize & Extract Tasks",
        note: note + section,
        summary: `Append summary${result.tasks.length ? ` with ${result.tasks.length} tasks` : ""} to the note`,
      };
    }
    // rewrite
    if (!note.trim()) throw new Error("The note is empty — write something first, then rewrite it.");
    const result = await rewriteNote(note, aiAbortRef.current?.signal);
    return {
      label: "Expand / Rewrite Note",
      note: result.text,
      summary: "Replace the note with the rewritten version",
    };
  };

  const restoreSnapshot = useCallback(
    async (snap: BoardSnapshot) => {
      const apiObj = apiRef.current;
      if (apiObj) {
        if (Object.keys(snap.files).length) apiObj.addFiles(Object.values(snap.files) as any[]);
        apiObj.updateScene({ elements: snap.elements as any });
      }
      elementsRef.current = snap.elements as any[];
      setNote(snap.note);
      const boardId = activeIdRef.current;
      if (boardId != null) {
        pendingCanvas.current = { boardId, json: serializeCanvas(snap.elements, snap.files) };
        pendingNote.current = { boardId, content: snap.note };
        await flushPending();
      }
    },
    [flushPending],
  );

  // One atomic, undoable apply shared by the preview modal and the chat
  // panel (AI Co-Pilot v2 Stage 2): snapshot first (one UndoStack push per
  // AI turn), then apply canvas and/or note halves together.
  const applyProposedChange = useCallback(
    async (proposed: ProposedChange, before: BoardSnapshot) => {
      undoStackRef.current.push(before);
      setUndoTick((t) => t + 1);
      try {
        if (proposed.files && Object.keys(proposed.files).length) {
          apiRef.current?.addFiles?.(Object.values(proposed.files) as any[]);
        }
        if (proposed.elements) {
          apiRef.current?.updateScene({ elements: proposed.elements as any });
          elementsRef.current = proposed.elements as any[];
          apiRef.current?.scrollToContent();
        }
        if (proposed.note != null) {
          setDrawerOpen(true);
          await saveNoteNow(proposed.note);
        }
        if (proposed.elements) {
          const boardId = activeIdRef.current;
          if (boardId != null) {
            pendingCanvas.current = {
              boardId,
              json: serializeCanvas(proposed.elements, apiRef.current?.getFiles?.() ?? {}),
            };
            await flushPending();
          }
        }
      } catch (e) {
        showError(e);
      }
    },
    [flushPending, saveNoteNow, showError],
  );

  const applyAiPreview = useCallback(async () => {
    if (!aiPreview) return;
    const { proposed, before } = aiPreview;
    setAiPreview(null);
    setDrawerTab("notes");
    await applyProposedChange(proposed, before);
  }, [aiPreview, applyProposedChange]);

  // Chat panel surface: classify a raw skill change against the live scene
  // (additive ⇒ auto-appliable), and apply it atomically when accepted.
  const classifyChatChange = useCallback(
    (change: ProposedChange) => classifyChange(captureSnapshot(), materializeSkillChange(change)),
    [captureSnapshot, materializeSkillChange],
  );

  const applyChatChange = useCallback(
    async (change: ProposedChange) => {
      await applyProposedChange(materializeSkillChange(change), captureSnapshot());
    },
    [applyProposedChange, materializeSkillChange, captureSnapshot],
  );

  // Stage 4 edit-tool changes are already-converted FULL element lists —
  // classify/apply them directly (no skeleton materialization/append).
  const classifyDirectChange = useCallback(
    (change: ProposedChange) => classifyChange(captureSnapshot(), change),
    [captureSnapshot],
  );
  const applyDirectChange = useCallback(
    async (change: ProposedChange) => {
      await applyProposedChange(change, captureSnapshot());
    },
    [applyProposedChange, captureSnapshot],
  );

  const getCanvasItems = useCallback(
    () =>
      elementsRef.current
        .filter((el: any) => !el.isDeleted)
        .map((el: any) => ({
          id: String(el.id),
          kind: el.type === "frame" ? "frame" : "element",
          label: el.type === "text" ? String(el.text ?? "").slice(0, 60) : el.type === "frame" ? String(el.name ?? "Frame") : `${el.type} element`,
        })),
    [],
  );

  const getSelectionText = useCallback((): string | null => {
    const apiObj = apiRef.current;
    if (!apiObj) return null;
    try {
      const sel = new Set(Object.keys(apiObj.getAppState().selectedElementIds ?? {}));
      if (!sel.size) return null;
      const texts = elementsRef.current
        .filter((el: any) => sel.has(el.id) && el.type === "text" && !el.isDeleted)
        .map((el: any) => String(el.text ?? ""));
      return texts.length ? texts.join("\n") : null;
    } catch {
      return null;
    }
  }, []);

  const getChatContext = useCallback(
    () => ({ note, canvasText: currentCanvasText(), selectionText: getSelectionText() }),
    [note, currentCanvasText, getSelectionText],
  );

  const doUndo = useCallback(async () => {
    const prev = undoStackRef.current.undo(captureSnapshot());
    if (!prev) return;
    setUndoTick((t) => t + 1);
    await restoreSnapshot(prev);
  }, [captureSnapshot, restoreSnapshot]);

  const doRedo = useCallback(async () => {
    const next = undoStackRef.current.redo(captureSnapshot());
    if (!next) return;
    setUndoTick((t) => t + 1);
    await restoreSnapshot(next);
  }, [captureSnapshot, restoreSnapshot]);

  // App-level undo/redo for note + AI changes. Inside the Excalidraw canvas
  // its own history handles Ctrl+Z, so we only act outside it.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.(".excalidraw")) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        void doUndo();
      } else if ((key === "z" && e.shiftKey) || key === "y") {
        e.preventDefault();
        void doRedo();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [doUndo, doRedo]);

  // Ctrl+L: open the chat panel and focus its composer (Stage 2).
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!isChatChord(e)) return;
      e.preventDefault();
      setDrawerOpen(true);
      setDrawerTab("chat");
      setChatFocusToken((t) => t + 1);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const STROKE_WIDTH_OPTIONS = [0.5, 1, 1.5, 2, 3, 4, 6, 8];
  const onStrokeWidthChange = useCallback((v: number) => {
    strokeWRef.current = v;
    setStrokeW(v);
    const apiObj = apiRef.current;
    if (!apiObj) return;
    apiObj.updateScene({ appState: { currentItemStrokeWidth: v } });
    const selIds = new Set(Object.keys(apiObj.getAppState().selectedElementIds ?? {}));
    if (selIds.size > 0) {
      apiObj.updateScene({
        elements: applyStrokeWidthToElements(apiObj.getSceneElements() as any[], selIds, v),
      });
    }
  }, []);

  if (loading) return <div className="p-8">Loading...</div>;

  const cycleTheme = () => {
    const order: ThemeSetting[] = ["dark", "light", "system"];
    const next = order[(order.indexOf(themeSetting) + 1) % order.length];
    setThemeSetting(next);
    api.setTheme(next).catch(showError);
  };

  return (
    <div className="flex h-full w-full bg-[#F6F7F9] text-slate-900 dark:bg-[#0D0F12] dark:text-slate-100">
      <aside
        aria-label="Boards navigation"
        className="w-[280px] shrink-0 border-r border-slate-200 dark:border-[#242933] bg-white dark:bg-[#14171C] flex flex-col select-none overflow-y-auto"
      >
        <div className="px-4 pt-3.5 pb-3 border-b border-slate-200/80 dark:border-[#242933] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-slate-900 dark:bg-blue-600 text-white flex items-center justify-center text-xs font-display font-bold tracking-tight shrink-0">
              W
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100 truncate">
                Whiteboard
              </h1>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {boards.length} {boards.length === 1 ? "board" : "boards"}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="wb-icon-btn shrink-0"
            title={`Theme: ${themeSetting} (click to switch)`}
            aria-label={`Switch theme, current ${themeSetting}`}
            onClick={cycleTheme}
          >
            {themeSetting === "light" ? (
              <Sun className="w-4 h-4" />
            ) : themeSetting === "dark" ? (
              <Moon className="w-4 h-4" />
            ) : (
              <Monitor className="w-4 h-4" />
            )}
          </button>
        </div>
        <div className="p-3 space-y-2 border-b border-slate-200/80 dark:border-[#242933]">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              className="wb-btn-primary"
              onClick={() => create("New Board").catch(showError)}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New</span>
            </button>
            <button
              type="button"
              className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200/80 text-slate-800 dark:bg-[#1C2028] dark:hover:bg-[#242934] dark:text-slate-200 border border-slate-200/80 dark:border-[#2B313D] transition-all duration-150 active:scale-[0.98] whitespace-nowrap cursor-pointer"
              onClick={() => setTemplatesOpen(true)}
            >
              <LayoutTemplate className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Template…</span>
            </button>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_34px] gap-1.5">
            <button
              type="button"
              className="min-w-0 flex items-center justify-center gap-1 px-2 py-2 rounded-lg text-[11.5px] font-medium text-slate-700 dark:text-slate-300 bg-slate-50 hover:bg-slate-100 dark:bg-[#181C22] dark:hover:bg-[#21262E] border border-slate-200/70 dark:border-[#262C36] transition-colors whitespace-nowrap cursor-pointer"
              onClick={() => setCaptureOpen(true)}
              title="Quick capture (Ctrl+Shift+N)"
            >
              <Zap className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span className="truncate">Quick capture</span>
            </button>
            <button
              type="button"
              className="min-w-0 flex items-center justify-center gap-1 px-2 py-2 rounded-lg text-[11.5px] font-medium text-slate-700 dark:text-slate-300 bg-slate-50 hover:bg-slate-100 dark:bg-[#181C22] dark:hover:bg-[#21262E] border border-slate-200/70 dark:border-[#262C36] transition-colors whitespace-nowrap cursor-pointer"
              onClick={() => setAskOpen(true)}
              title="Ask your notes (FTS retrieval + local LLM, streamed)"
            >
              <MessageSquareText className="w-3.5 h-3.5 text-blue-500 shrink-0" />
              <span className="truncate">Ask notes</span>
            </button>
            <button
              type="button"
              className="flex items-center justify-center rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 bg-slate-50 hover:bg-slate-100 dark:bg-[#181C22] dark:hover:bg-[#21262E] border border-slate-200/70 dark:border-[#262C36] transition-colors cursor-pointer"
              onClick={() => setHelpOpen(true)}
              title="Shortcuts (Ctrl+/)"
              aria-label="Keyboard shortcuts help"
            >
              <Keyboard className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex gap-1.5 items-center">
            <SkillChip label={skillLabel} onClick={() => setSkillsOpen(true)} />
            <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{skillMode === "do" ? "Do it for me" : skillMode}</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1E232C] border border-slate-200/70 dark:border-[#262C36] transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
              onClick={() => activeId != null && setPresentationOpen(true)}
              disabled={activeId == null}
              title="Step through frames full-screen"
            >
              <Play className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Present</span>
            </button>
            <button
              type="button"
              className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1E232C] border border-slate-200/70 dark:border-[#262C36] transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
              onClick={() => activeId != null && setHistoryOpen(true)}
              disabled={activeId == null}
              title="Version history: automatic snapshots with restore"
            >
              <History className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>History</span>
            </button>
          </div>
          <div className="pt-1">
            <div className="flex items-center justify-between mb-1.5 px-0.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Download className="w-3 h-3" />
                Export &amp; Import
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1" role="group" aria-label="Export board">
              {(["png", "svg", "pdf"] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className="px-2 py-1 rounded-md text-[11px] font-mono font-medium uppercase text-slate-600 dark:text-slate-300 bg-slate-50 hover:bg-slate-200/70 dark:bg-[#181C22] dark:hover:bg-[#232933] border border-slate-200/70 dark:border-[#262C36] transition-colors cursor-pointer disabled:opacity-40"
                  disabled={activeId == null}
                  onClick={() => exportScene(kind).catch(showError)}
                  title={`Export board as ${kind.toUpperCase()}`}
                >
                  {kind}
                </button>
              ))}
              <button
                type="button"
                className="px-2 py-1 rounded-md text-[11px] font-mono font-medium uppercase text-slate-600 dark:text-slate-300 bg-slate-50 hover:bg-slate-200/70 dark:bg-[#181C22] dark:hover:bg-[#232933] border border-slate-200/70 dark:border-[#262C36] transition-colors cursor-pointer disabled:opacity-40"
                disabled={activeId == null}
                onClick={() => exportActiveMarkdown().catch(showError)}
                title="Export this board's note as Markdown"
              >
                md
              </button>
              <button
                type="button"
                className="px-2 py-1 rounded-md text-[11px] font-mono font-medium uppercase text-slate-600 dark:text-slate-300 bg-slate-50 hover:bg-slate-200/70 dark:bg-[#181C22] dark:hover:bg-[#232933] border border-slate-200/70 dark:border-[#262C36] transition-colors cursor-pointer"
                onClick={() => exportBackupJson().catch(showError)}
                title="Full backup as JSON (boards, canvases, notes, tags)"
              >
                json
              </button>
              <button
                type="button"
                className="px-2 py-1 rounded-md text-[11px] font-mono font-medium uppercase text-slate-600 dark:text-slate-300 bg-slate-50 hover:bg-slate-200/70 dark:bg-[#181C22] dark:hover:bg-[#232933] border border-slate-200/70 dark:border-[#262C36] transition-colors cursor-pointer"
                onClick={() => exportBackupZip().catch(showError)}
                title="Full backup as ZIP (JSON + readable .md notes)"
              >
                zip
              </button>
              <label
                className="col-span-2 flex items-center justify-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-blue-700 dark:text-blue-300 bg-blue-50/70 hover:bg-blue-100/80 dark:bg-blue-950/40 dark:hover:bg-blue-900/50 border border-blue-200/80 dark:border-blue-900/60 transition-colors cursor-pointer whitespace-nowrap"
                title="Import a backup (.zip/.json) or a Markdown note (.md)"
              >
                <Upload className="w-3 h-3" />
                <span>Import</span>
                <input
                  type="file"
                  accept=".zip,.json,.md,.markdown,text/markdown"
                  className="hidden"
                  aria-label="Import backup or markdown file"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) importFile(f).catch(showError);
                  }}
                />
              </label>
            </div>
          </div>
          {backupMsg && <div className="text-xs text-slate-500 dark:text-slate-400" role="status">{backupMsg}</div>}
        </div>
        <div className="flex-1 min-h-0 flex flex-col p-3 gap-2">
          <div className="space-y-1.5">
            <div className="relative flex items-center">
              <Tag className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
              <input
                className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-[#181C22] border border-slate-200 dark:border-[#262C36] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all"
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value.replace(/^#/, ""))}
                placeholder="Filter by tag…"
                aria-label="Filter boards by tag"
              />
              {tagFilter && (
                <button
                  type="button"
                  className="absolute right-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  onClick={() => setTagFilter("")}
                  aria-label="Clear tag filter"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                void doSearch();
              }}
            >
              <div className="relative flex-1 flex items-center">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
                <input
                  className="w-full pl-8 pr-2 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-[#181C22] border border-slate-200 dark:border-[#262C36] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search boards/notes"
                  aria-label="Search boards and notes"
                />
              </div>
              <button
                type="submit"
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 hover:bg-slate-200 dark:bg-[#1E232B] dark:hover:bg-[#282F3A] border border-slate-200/80 dark:border-[#2B313D] transition-colors cursor-pointer"
              >
                Go
              </button>
            </form>
          </div>
          {hits.length > 0 && (
            <div className="flex flex-col gap-1" aria-label="Search results">
              {hits.map((h) => (
                <button
                  key={h.board_id}
                  type="button"
                  className="text-left rounded-lg px-2.5 py-1.5 hover:bg-slate-100 dark:hover:bg-[#1A1E26] transition-colors cursor-pointer"
                  onClick={() => {
                    selectBoard(h.board_id);
                    setHits([]);
                    setQuery("");
                  }}
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                    <Search className="w-3 h-3 text-slate-400 shrink-0" />
                    {h.name}
                  </span>
                  {h.snippet && (
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {h.snippet.split(/<\/?b>/).map((part, i, arr) =>
                        arr.length > 1 && i > 0 && i % 2 === 1 ? <mark key={i}>{part}</mark> : <span key={i}>{part}</span>,
                      )}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
          {(() => {
            const metaTags = new Map(allNotes.map((n) => [n.board_id, [...(n.tags ?? []), ...extractHashtags(n.content)]]));
            const visible = tagFilter
              ? boards.filter((b) => (metaTags.get(b.id) ?? b.tags ?? []).some((t) => t.toLowerCase() === tagFilter.toLowerCase()))
              : boards;
            if (visible.length === 0) {
              return (
                <div className="py-8 px-3 text-center">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {boards.length === 0 ? "No boards yet. Create one to start." : "No boards match your filter."}
                  </p>
                  {tagFilter && (
                    <button
                      type="button"
                      className="mt-2 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      onClick={() => setTagFilter("")}
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              );
            }
            return (
              <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-0.5 pt-1">
                {visible.map((b) => {
                  const isActive = activeId === b.id;
                  return (
                    <div
                      key={b.id}
                      className={`group relative rounded-lg border transition-all duration-150 ${
                        isActive
                          ? "bg-blue-50/70 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800/60"
                          : "bg-transparent border-transparent hover:bg-slate-100/80 dark:hover:bg-[#1A1E26]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 px-2.5 py-2">
                        <button
                          type="button"
                          className="flex-1 min-w-0 text-left cursor-pointer"
                          onClick={() => selectBoard(b.id)}
                        >
                          <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">{b.name}</div>
                          {(b.tags?.length ?? 0) > 0 && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              #{b.tags!.join(", #")}
                            </div>
                          )}
                        </button>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                          <button
                            type="button"
                            className="p-1 rounded text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-white/70 dark:hover:bg-[#252B36] transition-colors cursor-pointer"
                            onClick={() => {
                              const n = prompt("Rename", b.name);
                              if (n) rename(b.id, n).catch(showError);
                            }}
                            aria-label={`Rename ${b.name}`}
                            title="Rename board"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            className="p-1 rounded text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-white/70 dark:hover:bg-[#252B36] transition-colors cursor-pointer"
                            onClick={async () => {
                              if (await confirmAsync(`Move board "${b.name}" to trash? You can restore it from Trash.`)) remove(b.id).catch(showError);
                            }}
                            aria-label={`Delete ${b.name} (moves to trash)`}
                            title="Move to trash"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
        <div className="p-2.5 border-t border-slate-200/80 dark:border-[#242933] space-y-1">
          <button
            type="button"
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2129] transition-colors cursor-pointer"
            onClick={() => {
              void loadTrash().catch(showError);
              setTrashOpen(true);
            }}
          >
            <span className="flex items-center gap-2">
              <Trash2 className="w-3.5 h-3.5 text-slate-400" />
              <span>Trash</span>
            </span>
            {trash.length > 0 && (
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {trash.length}
              </span>
            )}
          </button>
          <ModelDownload />
          <button
            type="button"
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2129] transition-colors cursor-pointer"
            onClick={() => setSettingsOpen(true)}
          >
            <SettingsIcon className="w-3.5 h-3.5 text-slate-400" />
            <span>Settings</span>
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2129] transition-colors cursor-pointer"
            onClick={() => setPerfOpen(true)}
            title="Startup time, memory, 1000-element benchmark"
          >
            <Gauge className="w-3.5 h-3.5 text-slate-400" />
            <span>Performance</span>
          </button>
        </div>
      </aside>
      <main className="flex-1 relative" ref={mainRef}>
        {activeId == null ? (
          <div className="p-8 text-gray-500">No board selected. Create one to start.</div>
        ) : loadedFor !== activeId ? (
          <div className="p-8 text-gray-500">Loading board…</div>
        ) : (
          <CanvasErrorBoundary key={activeId} boardId={activeId}>
            <Excalidraw
              key={activeId}
              theme={resolvedTheme}
              initialData={canvasData ?? undefined}
              excalidrawAPI={(apiObj: any) => {
                apiRef.current = apiObj;
              }}
              onChange={(elements, appState, files) => {
                elementsRef.current = elements as any[];
                // Stage 3: track viewport for the ink overlay (rAF-throttled).
                if (inkOverlayOnRef.current && vpRaf.current == null) {
                  vpRaf.current = requestAnimationFrame(() => {
                    vpRaf.current = null;
                    const zoomValue = typeof appState.zoom === "number" ? (appState.zoom as unknown as number) : (appState.zoom as any)?.value;
                    setOverlayVp({
                      scrollX: appState.scrollX ?? 0,
                      scrollY: appState.scrollY ?? 0,
                      zoom: typeof zoomValue === "number" && zoomValue > 0 ? zoomValue : 1,
                    });
                  });
                }
                if (inkOverlayOnRef.current) {
                  if (inkRefreshTimer.current) clearTimeout(inkRefreshTimer.current);
                  inkRefreshTimer.current = setTimeout(() => void refreshInkItems(), 700);
                }
                const sel = appState.selectedElementIds ?? {};
                const firstSel = elements.find((e) => !e.isDeleted && sel[e.id]);
                const cur = (firstSel?.strokeWidth ?? appState.currentItemStrokeWidth ?? 2) as number;
                if (cur !== strokeWRef.current) {
                  strokeWRef.current = cur;
                  setStrokeW(cur);
                }
                scheduleSaveCanvas(elements, files);
              }}
            />
          </CanvasErrorBoundary>
        )}
        {activeId != null && inkOverlayOn && (
          <InkOverlay
            items={inkItems}
            scrollX={overlayVp.scrollX}
            scrollY={overlayVp.scrollY}
            zoom={overlayVp.zoom}
            onCorrect={correctInk}
            onTranscribe={() => void transcribeAllInk()}
          />
        )}
        {activeId != null && (
          <div
            className="absolute top-[4.5rem] left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 px-2 py-1.5 rounded-xl bg-white/95 dark:bg-[#161920]/95 backdrop-blur-md border border-slate-200/90 dark:border-[#272D38] shadow-sm max-w-[96%] overflow-x-auto"
            role="toolbar"
            aria-label="Canvas insert tools"
          >
            <button
              type="button"
              className="wb-btn disabled:opacity-40"
              onClick={() => void doUndo()}
              disabled={!undoStackRef.current.canUndo()}
              title="Undo AI/note change (Ctrl+Z outside canvas)"
              aria-label="Undo"
            >
              <Undo2 className="w-3.5 h-3.5" />
              Undo{undoTick >= 0 && undoStackRef.current.canUndo() ? ` (${undoStackRef.current.undoDepth})` : ""}
            </button>
            <button
              type="button"
              className="wb-btn disabled:opacity-40"
              onClick={() => void doRedo()}
              disabled={!undoStackRef.current.canRedo()}
              title="Redo (Ctrl+Y outside canvas)"
              aria-label="Redo"
            >
              <Redo2 className="w-3.5 h-3.5" />
              Redo
            </button>
            <button type="button" className="wb-btn" onClick={insertSticky} title="Insert a sticky note">
              <StickyNote className="w-3.5 h-3.5" />
              Sticky
            </button>
            <button type="button" className="wb-btn" onClick={insertFrame} title="Insert a frame/section">
              <Frame className="w-3.5 h-3.5" />
              Frame
            </button>
            <button
              type="button"
              className={`wb-btn ${inkOverlayOn ? "bg-blue-50 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300" : ""}`}
              onClick={() => setInkOverlayOn((v) => !v)}
              aria-pressed={inkOverlayOn}
              title="Show vision readings of your handwriting (click a reading to correct it)"
            >
              <PenLine className="w-3.5 h-3.5" />
              Ink readings
            </button>
            <label className="wb-btn cursor-pointer" title="Insert an image (also: paste or drag onto canvas)">
              <ImagePlus className="w-3.5 h-3.5" />
              Image
              <input
                type="file"
                accept="image/*"
                className="hidden"
                aria-label="Insert image file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) insertImageFile(f).catch(showError);
                }}
              />
            </label>
            <div className="flex items-center gap-1 pl-1.5 ml-0.5 border-l border-slate-200/80 dark:border-[#29303C]">
              <PenLine className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              <select
                aria-label="Stroke width"
                title="Stroke width — applies to the current selection and new shapes"
                value={strokeW}
                onChange={(e) => onStrokeWidthChange(parseFloat(e.target.value))}
                className="rounded-md bg-slate-50 dark:bg-[#181C22] border border-slate-200/70 dark:border-[#262C36] text-xs font-medium text-slate-700 dark:text-slate-200 px-1 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all cursor-pointer"
              >
                {[...(STROKE_WIDTH_OPTIONS.includes(strokeW) ? [] : [strokeW]), ...STROKE_WIDTH_OPTIONS]
                  .sort((a, b) => a - b)
                  .map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
              </select>
            </div>
          </div>
        )}
        {saved && <div role="status" className="absolute top-3.5 right-3.5 z-40 bg-emerald-600 text-white text-xs font-medium px-2.5 py-1.5 rounded-lg shadow-xs">Saved</div>}
        {error && (
          <div
            className="absolute top-[8rem] left-1/2 -translate-x-1/2 bg-rose-600 text-white text-xs font-medium px-3.5 py-2 rounded-lg shadow-lg z-50 cursor-pointer max-w-[80%]"
            onClick={() => setError("")}
            title="Click to dismiss"
          >
            {error}
          </div>
        )}
        <StatusPill />
        <PresentationMode
          open={presentationOpen}
          elements={elementsRef.current}
          onViewport={(step) => {
            const vw = Math.max(300, window.innerWidth * 0.65);
            const vh = Math.max(200, window.innerHeight * 0.85);
            const zoomValue = Math.max(0.1, Math.min(2, Math.min(vw / Math.max(1, step.width), vh / Math.max(1, step.height))));
            apiRef.current?.updateScene({
              appState: {
                scrollX: vw / (2 * zoomValue) - (step.x + step.width / 2),
                scrollY: vh / (2 * zoomValue) - (step.y + step.height / 2),
                zoom: { value: zoomValue },
              } as any,
            });
          }}
          onClose={() => setPresentationOpen(false)}
        />
        <TemplatesModal
          open={templatesOpen}
          onClose={() => setTemplatesOpen(false)}
          onPick={(t) => {
            void flushPending()
              .then(() => create(`${TEMPLATE_LABELS[t]} template`))
              .then((b) => setPendingTemplate({ boardId: b.id, template: t }))
              .catch(showError);
          }}
        />
        <AiCommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          onStop={() => aiAbortRef.current?.abort()}
          onAction={async (a) => {
            aiAbortRef.current = new AbortController();
            try {
              const proposed = await handleAiAction(a);
              if (proposed) setAiPreview({ proposed, before: captureSnapshot() });
            } finally {
              aiAbortRef.current = null;
            }
          }}
        />
        <AskPanel open={askOpen} onClose={() => setAskOpen(false)} onNavigate={(id) => selectBoard(id)} onCaptureCanvasImage={captureCanvasDataUrl} />
        <SkillsBar
          open={skillsOpen}
          onClose={() => setSkillsOpen(false)}
          selected={activeSkillId}
          onSelectedChange={setActiveSkillId}
          mode={skillMode}
          onModeChange={setSkillMode}
          skills={skillOptions}
          onRun={(msg) => void runSkill(msg).catch(showError)}
          onContinue={() => void runContinue().catch(showError)}
          busy={skillBusy}
        />
        <AiPreviewModal
          proposed={aiPreview?.proposed ?? null}
          before={aiPreview?.before ?? { elements: [], files: {}, note: "" }}
          onAccept={() => void applyAiPreview()}
          onReject={() => setAiPreview(null)}
        />
        <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
        <ConfirmDialog />
        <OnboardingModal open={onboardingOpen} onClose={dismissOnboarding} />
        <PerfModal
          open={perfOpen}
          onClose={() => setPerfOpen(false)}
          startupMs={startupMs}
          elementCount={elementsRef.current.filter((el: any) => !el.isDeleted).length}
        />
        {dbLockedState && (
          <UnlockModal
            onUnlocked={() => {
              setDbLockedState(false);
              void load().catch(showError);
            }}
          />
        )}
        <TrashModal
          open={trashOpen}
          trash={trash}
          onClose={() => setTrashOpen(false)}
          onRestore={(id) => void restore(id).catch(showError)}
          onPermanentDelete={(id) => void permanentDelete(id).catch(showError)}
        />
        <HistoryModal
          open={historyOpen}
          boardId={activeId}
          boardName={boards.find((b) => b.id === activeId)?.name ?? ""}
          onClose={() => setHistoryOpen(false)}
          onBeforeSnapshot={() => flushPending()}
          onRestored={() => {
            // Drop any pending debounced saves so they cannot overwrite
            // the restored state, then reload canvas + note from the DB.
            if (saveTimer.current) clearTimeout(saveTimer.current);
            if (noteTimer.current) clearTimeout(noteTimer.current);
            pendingCanvas.current = null;
            pendingNote.current = null;
            setLoadedFor(null);
            loadedForRef.current = null;
            setBoardReloadTick((t) => t + 1);
          }}
          onError={showError}
        />
        <QuickCapture open={captureOpen} onClose={() => setCaptureOpen(false)} onCreate={handleQuickCapture} />
        <SettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          onSkillsChanged={() => setSkillsVersion((v) => v + 1)}
          onSaved={(r) => {
            setThemeSetting(normalizeTheme(r.settings.theme));
            if (r.restart_error) {
              setError(`Settings saved, but restarting the AI server failed: ${r.restart_error}`);
            } else {
              setError("");
            }
          }}
        />
      </main>
      <aside
        aria-label="Board side panel"
        className={`shrink-0 h-full flex flex-col bg-white dark:bg-[#14171C] border-l border-slate-200 dark:border-[#242933] transition-all duration-150 ${drawerOpen ? "w-[356px] max-w-[92vw]" : "w-10"}`}
      >
        <div className="px-3.5 py-2.5 border-b border-slate-200/80 dark:border-[#242933] flex items-center justify-between gap-2 shrink-0">
          {drawerOpen && (
            <div className="flex items-center gap-2 min-w-0">
              <div
                className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1C2028] border border-slate-200/70 dark:border-[#29303C]"
                role="group"
                aria-label="Side panel tab"
              >
                {(["chat", "notes"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`px-3 py-1 text-xs font-medium rounded-md border border-transparent capitalize transition-colors whitespace-nowrap cursor-pointer ${
                      drawerTab === t
                        ? "bg-white dark:bg-[#282E39] text-slate-900 dark:text-slate-100 shadow-xs border-slate-200/80 dark:border-[#363E4D]"
                        : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    }`}
                    onClick={() => setDrawerTab(t)}
                    aria-pressed={drawerTab === t}
                  >
                    {t}
                  </button>
                ))}
              </div>
              {drawerTab === "notes" && (
                <div
                  className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1C2028] border border-slate-200/70 dark:border-[#29303C]"
                  role="group"
                  aria-label="Note view mode"
                >
                  {(["edit", "split", "preview"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`px-3 py-1 text-xs font-medium rounded-md border border-transparent capitalize transition-colors whitespace-nowrap cursor-pointer ${
                        noteMode === m
                          ? "bg-white dark:bg-[#282E39] text-slate-900 dark:text-slate-100 shadow-xs border-slate-200/80 dark:border-[#363E4D]"
                          : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                      }`}
                      onClick={() => setNoteMode(m)}
                      aria-pressed={noteMode === m}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            className="wb-icon-btn shrink-0"
            onClick={() => setDrawerOpen((o) => !o)}
            aria-label="Toggle side panel"
            aria-expanded={drawerOpen}
            title={drawerOpen ? "Collapse side panel" : "Expand side panel"}
          >
            {drawerOpen ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
          </button>
        </div>
        {drawerOpen && drawerTab === "chat" && (
          <AiChatPanel
            boardId={activeId}
            boardNames={boards.filter((b) => !b.deleted_at).map((b) => b.name)}
            getContext={getChatContext}
            getCanvasItems={getCanvasItems}
            skillOptions={skillOptions}
            runSkill={executeSkillRun}
            runCopilot={runCopilotTurn}
            applyEditChange={applyDirectChange}
            classifyEditChange={classifyDirectChange}
            classifyChange={classifyChatChange}
            applyChange={applyChatChange}
            undoLastAi={() => void doUndo()}
            canUndoAi={undoStackRef.current.canUndo()}
            focusToken={chatFocusToken}
          />
        )}
        {drawerOpen && drawerTab === "notes" && (
          <div className="flex-1 min-h-0 flex flex-col p-3 gap-2 overflow-y-auto">
            {(noteMode === "edit" || noteMode === "split") && (
              <textarea
                className={`${noteMode === "split" ? "flex-1 min-h-0" : "flex-1"} w-full p-3 rounded-lg bg-slate-50 dark:bg-[#111419] border border-slate-200 dark:border-[#2A303B] font-mono text-xs leading-relaxed text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all resize-none`}
                value={note}
                aria-label="Board note (markdown)"
                placeholder={"# Note\n\n- [ ] task\n\n[[Other board]]"}
                onChange={(e) => scheduleSaveNote(e.target.value)}
              />
            )}
            {(noteMode === "preview" || noteMode === "split") && (
              <NotePreview
                note={note}
                onToggleChecklist={(occurrence, checked) => scheduleSaveNote(toggleCheckbox(note, occurrence, checked))}
                onWikiLink={(name) => navigateToBoardName(name)}
              />
            )}
            {activeId != null && (
              <div className="text-xs space-y-2.5 pt-1">
                <div className="flex flex-wrap gap-1.5 items-center" aria-label="Board tags">
                  <span className="font-display text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Tags</span>
                  {(boards.find((b) => b.id === activeId)?.tags ?? []).map((t) => (
                    <button
                      key={t}
                      type="button"
                      className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-[#1C2028] border border-slate-200/70 dark:border-[#29303C] hover:bg-slate-200/80 dark:hover:bg-[#232933] transition-colors cursor-pointer"
                      title="Click to remove tag"
                      onClick={() => {
                        const cur = boards.find((b) => b.id === activeId)?.tags ?? [];
                        void setTags(activeId, cur.filter((x) => x !== t)).catch(showError);
                      }}
                    >
                      #{t} ×
                    </button>
                  ))}
                </div>
                <form
                  className="flex gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const additions = tagDraft.split(",").map((s) => s.trim()).filter(Boolean);
                    if (!additions.length || activeId == null) return;
                    const cur = boards.find((b) => b.id === activeId)?.tags ?? [];
                    void setTags(activeId, [...cur, ...additions])
                      .then(() => setTagDraft(""))
                      .catch(showError);
                  }}
                >
                  <input
                    className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-[#181C22] border border-slate-200 dark:border-[#262C36] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all"
                    value={tagDraft}
                    onChange={(e) => setTagDraft(e.target.value)}
                    placeholder="add, tags"
                    aria-label="Add tags (comma separated)"
                  />
                  <button
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 hover:bg-slate-200 dark:bg-[#1E232B] dark:hover:bg-[#282F3A] border border-slate-200/80 dark:border-[#2B313D] transition-colors cursor-pointer"
                    type="submit"
                  >
                    Add
                  </button>
                </form>
                <BacklinksPanel
                  current={
                    activeId == null
                      ? null
                      : {
                          board_id: activeId,
                          name: boards.find((b) => b.id === activeId)?.name ?? "",
                          content: note,
                          tags: boards.find((b) => b.id === activeId)?.tags ?? [],
                        }
                  }
                  allNotes={allNotes}
                  links={boardLinks}
                  onNavigate={(id) => selectBoard(id)}
                />
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
