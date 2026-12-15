export type Shortcut = { id: string; keys: string; action: string };

export const SHORTCUTS: Shortcut[] = [
  { id: "ai-palette", keys: "Ctrl+K", action: "Open AI actions palette" },
  { id: "chat-focus", keys: "Ctrl+L", action: "Open chat panel and focus composer" },
  { id: "quick-capture", keys: "Ctrl+Shift+N", action: "Quick capture: new note fast" },
  { id: "save", keys: "Ctrl+S", action: "Save canvas and note now" },
  { id: "present", keys: "Ctrl+P", action: "Presentation mode (step frames)" },
  { id: "help", keys: "Ctrl+/", action: "This shortcuts dialog" },
  { id: "undo", keys: "Ctrl+Z", action: "Undo AI/note change (canvas has its own undo inside it)" },
  { id: "redo", keys: "Ctrl+Y / Ctrl+Shift+Z", action: "Redo AI/note change" },
  { id: "search", keys: "Enter in search box", action: "Run full-text search" },
  { id: "present-nav", keys: "← → / Space / Esc", action: "Step frames / exit presentation" },
  { id: "close-dialog", keys: "Esc", action: "Close dialog / reject AI preview" },
  { id: "capture-submit", keys: "Ctrl+Enter", action: "Save quick capture" },
];

export function isQuickCaptureChord(e: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; key?: string }): boolean {
  return Boolean((e.ctrlKey || e.metaKey) && e.shiftKey && e.key?.toLowerCase() === "n");
}

export function isHelpChord(e: { ctrlKey?: boolean; metaKey?: boolean; key?: string }): boolean {
  return Boolean((e.ctrlKey || e.metaKey) && e.key === "/");
}

export function isChatChord(e: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; key?: string }): boolean {
  return Boolean((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key?.toLowerCase() === "l");
}
