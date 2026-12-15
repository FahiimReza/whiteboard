# Local-AI Whiteboard + Notes

Tauri v2 desktop app: Excalidraw whiteboards with per-board markdown notes,
SQLite persistence (boards / canvas snapshots / notes / FTS5 search), and a
fully local AI sidecar (llama.cpp running a GGUF model chosen from the built-in
catalog in Settings — PrismML Ternary Bonsai 2 vision models or Qwen3-4B)
exposed via Ctrl-K AI actions. Everything runs offline after the one-time
model download; no cloud calls, no telemetry.

See `FEATURES.md` for the full 30-feature audit table with implementation
status and evidence.

## Features

Canvas & boards

- Infinite Excalidraw canvas: pan/zoom, bound arrows that stay attached to
  shapes, frames, sticky-note and image insertion (pasted/dragged images are
  persisted and survive reload)
- Multiple boards: create / rename / delete, debounced autosave of canvas
  (elements **and** embedded image files) + note
- Templates: Brainstorm, Flowchart, Kanban, Retrospective, Mind Map — one
  click creates a board pre-populated with bound-connector skeletons
- Presentation mode (Ctrl+P): steps through frames in reading order,
  arrow/space navigation, Esc exits, fullscreen optional
- Export board to PNG / SVG / PDF (landscape A4, content-fit), single-board
  Markdown export — all via native Save dialogs (no browser downloads)

Notes & knowledge

- Markdown note per board with edit / split / live-preview modes, interactive
  task-list checkboxes in preview, and `[[Board Name]]` wikilinks that
  navigate to the named board
- Backlinks panel: boards whose notes link to the current board
- Tags per board plus `#hashtags` in notes; sidebar tag filter covers both
- Full-text search (SQLite FTS5) across board names and notes with highlighted
  snippets
- Quick capture (Ctrl+Shift+N): title + note in one dialog, saved as a new
  board instantly (`Ctrl+Enter` saves)
- Ask your notes: question answered from your boards/notes only — FTS5
  retrieval over names + notes, then a grounded local-model answer with the
  source snippets shown

Safety nets

- Version history: automatic snapshots (throttled to one per minute per
  board, latest 50 kept) plus manual snapshots; restore prepends a
  "before-restore" snapshot so a restore is itself undoable
- Trash: deleting a board soft-deletes it; restore or permanently delete
  from the Trash dialog
- Backup & import: whole-library JSON or ZIP (boards + notes + canvas),
  single-board `.md` import. Import always creates new boards and never
  touches existing ones — importing the same backup twice yields two
  identical sets of boards, so rename or trash the extras if you don't want
  duplicates
- App-level undo/redo (Ctrl+Z / Ctrl+Y) for AI-applied changes and note
  rewrites, in addition to Excalidraw's own canvas undo

AI (local model, Ctrl-K)

- Cluster canvas text into topics, summarize + extract tasks into the note,
  generate a flowchart from note/canvas text, expand/rewrite the note — all
  JSON-schema-constrained with retry + Zod validation. A rewrite that comes
  back near-identical to the original is detected (word-set similarity) and
  retried once at higher temperature; if it echoes again, it errors instead
  of silently proposing a no-op
- Every AI action first computes a proposed change shown in a preview dialog
  (before/after); nothing is applied until you Accept, and Accept applies
  atomically as one undoable step
- Streaming tokens with a working Stop button; AI status pill
  (loading/ready/missing-model/error) and one-click sidecar restart
- The sidecar is spawned with a random per-launch API key on 127.0.0.1, its
  PID is recorded in `llama-server.pid`, and it is killed on clean exit; if
  the app is force-killed, the next launch kills the orphaned sidecar before
  spawning a new one. No `llama-server` process survives a clean quit

Settings, theme & privacy

- Settings: GPU layers / threads / context size, light/dark/system theme
  (app chrome and canvas), and a custom data folder (takes effect on next
  launch; the default folder keeps a pointer file)
- Optional database encryption (**basic protection**, custom scheme):
  passphrase-protected, encrypt-then-MAC (PBKDF2-HMAC-SHA256, 100k
  iterations, per-file salt). SQLCipher (`rusqlite/bundled-sqlcipher`) was
  evaluated and does not build on the reference Windows setup (it needs an
  OpenSSL SDK; the vendored-OpenSSL build needs a full Perl), so this
  scheme is kept. Unlike a naive whole-file scheme, the decrypted database
  is held **only in memory** while the app runs (SQLite deserialize) and
  the encrypted file is rewritten on exit and at least every 30 seconds —
  no plaintext copy is ever written to disk while encryption is on, even
  after a crash (a crash can lose up to ~30 seconds of edits). Writes are
  atomic (fsynced temp file + rename) and the previous encrypted copy is
  kept as `whiteboard.db.enc.bak`, so a failed write never destroys the
  last good database. A lost
  passphrase is **unrecoverable**: export a ZIP backup before enabling.
  Anyone who can use the unlocked app can disable encryption in Settings
  without re-entering the passphrase, so this protects a powered-off
  disk/laptop, not a running or unlocked session
- First-run onboarding explains the one-time ~2.5 GB model download, its
  SHA-256 verification, and that everything else works offline without it.
  The download checks free disk space first and resumes over HTTP `Range`
  if interrupted — a partial `.part` file is kept and continued, not
  restarted
- Accessibility: labelled controls throughout, focus-visible outlines,
  dialogs are labelled modal surfaces with Esc to close
- Performance panel: time-to-boards-loaded, document load, JS heap,
  live element count, and a 1000-element benchmark (presentation-step
  computation + serialization). Measured on the dev machine: ~0.2 ms per
  pass over 1000 elements; sidecar model ~2.6 GB resident, app shell tens
  of MB

Voice notes are intentionally **not** included: there is no local speech
engine in this build, the WebView2 `SpeechRecognition` API sends audio to a
cloud service (which would break the offline guarantee), and bundling a
whisper.cpp binary + model would exceed the one-time-download allowance.

Keyboard shortcuts: `Ctrl+K` AI palette, `Ctrl+Shift+N` quick capture,
`Ctrl+S` save now, `Ctrl+P` present, `Ctrl+/` shortcut help, `Ctrl+Z/Y`
undo/redo app changes, `Ctrl+Enter` save quick capture, `Esc` close dialogs.
Full list inside the app via the `⌨ ?` button.

## Build

Prerequisites: Node 20+, Rust toolchain, WebView2 (Windows).

```powershell
scripts/fetch-llama.ps1        # downloads llama-server (Vulkan) + DLLs into src-tauri/binaries
npm install
npm run tauri dev
```

Notes:

- `scripts/fetch-llama.ps1 -Variant cuda|cpu` selects a different llama.cpp build.
- The sidecar binary and DLLs are gitignored; run the fetch script after cloning.
- The whiteboard works without the sidecar/model — AI features report "model not downloaded" until you use the Download button in the sidebar (~2.5 GB, stored in the app-data `models/` folder, SHA-256 verified).
- Builds: `npm run build` (frontend), `cargo check` in `src-tauri/`, `npm run tauri build` (installer).
- Verify: `npm test` (Vitest), `cargo test --manifest-path src-tauri/Cargo.toml`, `npm run lint` (eslint + `tsc --noEmit`).

## Layout

- `src/` — React UI (`App.tsx`, components, zustand board store, `lib/aiActions.ts`, `lib/canvasElements.ts`, `lib/aiChange.ts`, `lib/backup.ts`, `lib/ask.ts`, `lib/perf.ts`, …)
- `src-tauri/src/` — Rust commands (`lib.rs`), SQLite (`db.rs`), llama.cpp sidecar lifecycle (`llm_sidecar.rs`), model manager (`model_manager.rs`), persisted settings (`settings.rs`), database encryption (`enc.rs`)

## Data folder

Default: `%APPDATA%\com.diego.whiteboard\` containing `whiteboard.db`
(plain or encrypted, see above), `models/` (the GGUF model),
`settings.json`, `llama-server.pid`, and `llama-server.log`. A custom data
folder can be set in Settings (applies on next launch).
