import { useEffect, useState, useCallback, useRef, Component, type ReactNode } from "react";
import { Excalidraw, convertToExcalidrawElements } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useBoardStore } from "@/store/useBoardStore";
import { api } from "@/lib/api";
import { clusterElements, generateFlowchart, rewriteNote, summarizeText, type CanvasTextItem } from "@/lib/aiActions";
import AiCommandPalette, { type AiActionId } from "@/components/AiCommandPalette";
import ModelDownload from "@/components/ModelDownload";
import SettingsModal from "@/components/SettingsModal";
import StatusPill from "@/components/StatusPill";

type SearchHit = { id: number; name: string };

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
  const { boards, activeId, loading, load, create, rename, remove, setActive } = useBoardStore();
  const [canvasData, setCanvasData] = useState<any>(null);
  const [loadedFor, setLoadedFor] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [preview, setPreview] = useState(false);
  const [saved, setSaved] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [error, setError] = useState("");

  const apiRef = useRef<any>(null);
  const elementsRef = useRef<any[]>([]);
  const activeIdRef = useRef<number | null>(null);
  const loadedForRef = useRef<number | null>(null);
  const saveTimer = useRef<any>(null);
  const noteTimer = useRef<any>(null);
  const pendingCanvas = useRef<{ boardId: number; json: string } | null>(null);
  const pendingNote = useRef<{ boardId: number; content: string } | null>(null);
  const savedTimer = useRef<any>(null);

  const showError = useCallback((e: unknown) => {
    setError(e instanceof Error ? e.message : String(e));
  }, []);

  const flashSaved = useCallback(() => {
    setSaved(true);
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(false), 1200);
  }, []);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  useEffect(() => {
    load().catch(showError);
    // load once on mount (stable zustand actions)
  }, []);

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
            const raw = JSON.parse(json);
            // Never restore appState: it contains a Map (collaborators)
            // that JSON round-trips to a plain object and crashes
            // Excalidraw on load. Only elements/files are safe to restore.
            parsed = {
              elements: Array.isArray(raw?.elements) ? raw.elements : [],
              files: raw?.files ?? undefined,
            };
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
  }, [activeId, showError]);

  const scheduleSaveCanvas = useCallback(
    (elements: any) => {
      const boardId = activeIdRef.current;
      if (boardId == null || loadedForRef.current !== boardId) return;
      // Persist elements only — appState holds non-serializable values
      // (e.g. collaborators Map) that crash Excalidraw when restored.
      pendingCanvas.current = { boardId, json: JSON.stringify({ elements }) };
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
    void flushPending().finally(() => {
      setHits([]);
      setActive(id);
    });
  };

  const doSearch = async () => {
    const q = query.trim();
    if (!q) return;
    try {
      const res = await api.search(q);
      setHits(res.map(([id, name]) => ({ id, name })));
      if (!res.length) showError(`No boards match "${q}"`);
    } catch (e) {
      showError(e);
    }
  };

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

  const handleAiAction = async (action: AiActionId) => {
    const apiObj = apiRef.current;
    if (!apiObj) throw new Error("Canvas is not ready yet");
    if (action === "cluster") {
      const items = canvasTextItems();
      if (!items.length) throw new Error("No text elements on the canvas to cluster. Add some text first.");
      const result = await clusterElements(items);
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
      apiObj.updateScene({ elements: [...moved, ...headerEls] });
      return;
    }
    if (action === "flowchart") {
      const source = [note.trim(), canvasTextItems().map((i) => i.text).join("\n")].filter(Boolean).join("\n\n");
      if (!source) throw new Error("Nothing to draw a flowchart from. Add a note or canvas text first.");
      const fc = await generateFlowchart(source);
      if (!fc.nodes.length) throw new Error("AI returned no flowchart nodes");
      const W = 220, H = 80;
      const at = new Map<string, { x: number; y: number }>();
      const skeletons: any[] = [];
      fc.nodes.forEach((node, i) => {
        const x = 100 + (i % 3) * 290;
        const y = 100 + Math.floor(i / 3) * 170;
        at.set(node.id, { x, y });
        skeletons.push({ type: "rectangle", x, y, width: W, height: H, label: { text: node.label } });
      });
      for (const edge of fc.edges) {
        const a = at.get(edge.from);
        const b = at.get(edge.to);
        if (!a || !b) continue;
        skeletons.push({
          type: "arrow",
          x: a.x + W,
          y: a.y + H / 2,
          points: [[0, 0], [b.x - (a.x + W), b.y + H / 2 - (a.y + H / 2)]],
          endArrowhead: "arrow",
        });
      }
      const els = convertToExcalidrawElements(skeletons, { regenerateIds: true });
      apiObj.updateScene({ elements: [...elementsRef.current, ...els] });
      apiObj.scrollToContent();
      return;
    }
    if (action === "summarize") {
      const source = [note.trim(), canvasTextItems().map((i) => i.text).join("\n")].filter(Boolean).join("\n\n");
      if (!source) throw new Error("Nothing to summarize. Add a note or canvas text first.");
      const result = await summarizeText(source);
      const section =
        `\n\n## Summary\n\n${result.summary}` +
        (result.tasks.length ? `\n\n### Tasks\n\n${result.tasks.map((t) => `- [ ] ${t}`).join("\n")}` : "");
      await saveNoteNow(note + section);
      return;
    }
    // rewrite
    if (!note.trim()) throw new Error("The note is empty — write something first, then rewrite it.");
    const result = await rewriteNote(note);
    await saveNoteNow(result.text);
    setDrawerOpen(true);
    setPreview(false);
  };

  if (loading) return <div className="p-8">Loading...</div>;

  return (
    <div className="flex h-full w-full">
      <aside className="w-56 border-r p-3 flex flex-col gap-2 overflow-y-auto">
        <div className="font-bold">Boards</div>
        <button
          className="bg-black text-white rounded px-2 py-1"
          onClick={() => create("New Board").catch(showError)}
        >
          + New
        </button>
        {boards.map((b) => (
          <div key={b.id} className={`flex items-center gap-1 ${activeId === b.id ? "font-bold" : ""}`}>
            <button className="flex-1 text-left truncate" onClick={() => selectBoard(b.id)}>
              {b.name}
            </button>
            <button
              onClick={() => {
                const n = prompt("Rename", b.name);
                if (n) rename(b.id, n).catch(showError);
              }}
            >
              ✎
            </button>
            <button
              onClick={() => {
                if (confirm(`Delete board "${b.name}"?`)) remove(b.id).catch(showError);
              }}
            >
              ✕
            </button>
          </div>
        ))}
        <div className="flex gap-1">
          <input
            className="border flex-1 px-1 min-w-0"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void doSearch()}
            placeholder="Search boards/notes"
          />
          <button onClick={() => void doSearch()}>Go</button>
        </div>
        {hits.length > 0 && (
          <div className="flex flex-col gap-1">
            {hits.map((h) => (
              <button
                key={h.id}
                className="text-left text-sm hover:bg-gray-100 rounded px-1 truncate"
                onClick={() => {
                  selectBoard(h.id);
                  setHits([]);
                  setQuery("");
                }}
              >
                🔍 {h.name}
              </button>
            ))}
          </div>
        )}
        <div className="mt-auto flex flex-col gap-2">
          <ModelDownload />
          <button className="border rounded px-2 py-1 text-left" onClick={() => setSettingsOpen(true)}>
            ⚙ Settings
          </button>
        </div>
      </aside>
      <main className="flex-1 relative">
        {activeId == null ? (
          <div className="p-8 text-gray-500">No board selected. Create one to start.</div>
        ) : loadedFor !== activeId ? (
          <div className="p-8 text-gray-500">Loading board…</div>
        ) : (
          <CanvasErrorBoundary key={activeId} boardId={activeId}>
            <Excalidraw
              key={activeId}
              initialData={canvasData ?? undefined}
              excalidrawAPI={(apiObj: any) => {
                apiRef.current = apiObj;
              }}
              onChange={(elements) => {
                elementsRef.current = elements as any[];
                scheduleSaveCanvas(elements);
              }}
            />
          </CanvasErrorBoundary>
        )}
        {saved && <div className="absolute top-2 right-2 bg-green-600 text-white text-xs px-2 py-1 rounded">Saved</div>}
        {error && (
          <div
            className="absolute top-2 left-1/2 -translate-x-1/2 bg-red-600 text-white text-xs px-3 py-1 rounded z-50 cursor-pointer max-w-[80%]"
            onClick={() => setError("")}
            title="Click to dismiss"
          >
            {error}
          </div>
        )}
        <StatusPill />
        <AiCommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} onAction={handleAiAction} />
        <SettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          onSaved={(r) =>
            r.restart_error
              ? setError(`Settings saved, but restarting the AI server failed: ${r.restart_error}`)
              : setError("")
          }
        />
      </main>
      <aside className={`border-l transition-all ${drawerOpen ? "w-80" : "w-8"} p-2`}>
        <button onClick={() => setDrawerOpen((o) => !o)}>{drawerOpen ? "›" : "‹"}</button>
        {drawerOpen && (
          <div className="flex flex-col h-full gap-2">
            <div className="flex gap-2">
              <button className={`px-2 py-1 rounded ${!preview ? "bg-black text-white" : "border"}`} onClick={() => setPreview(false)}>
                Edit
              </button>
              <button className={`px-2 py-1 rounded ${preview ? "bg-black text-white" : "border"}`} onClick={() => setPreview(true)}>
                Preview
              </button>
            </div>
            {preview ? (
              <div className="prose flex-1 overflow-auto">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{note}</ReactMarkdown>
              </div>
            ) : (
              <textarea className="flex-1 border p-2" value={note} onChange={(e) => scheduleSaveNote(e.target.value)} />
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
