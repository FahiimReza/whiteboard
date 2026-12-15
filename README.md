# Local-AI Whiteboard + Notes

Tauri v2 desktop app: Excalidraw whiteboards with per-board markdown notes,
SQLite persistence (boards / canvas snapshots / notes / FTS5 search), and a
fully local AI sidecar (llama.cpp running Qwen3-4B-Instruct-2507 Q4_K_M)
exposed via Ctrl-K AI actions. Everything runs offline after the one-time
model download; no cloud calls.

## Features

- Multiple boards: create / rename / delete, debounced autosave of canvas + note
- Markdown note per board (edit/preview), full-text search across board names and notes
- AI actions (Ctrl-K): cluster canvas text into topics, summarize + extract tasks into the note, generate a flowchart from note/canvas text, expand/rewrite the note — all JSON-schema-constrained with retry + Zod validation
- AI status pill (loading/ready/missing-model/error), settings for GPU layers / threads / context size (persisted, applied via sidecar restart)
- First-run model download from Hugging Face with progress bar and SHA-256 verification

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

## Layout

- `src/` — React UI (`App.tsx`, components, zustand board store, `lib/aiActions.ts`)
- `src-tauri/src/` — Rust commands (`lib.rs`), SQLite (`db.rs`), llama.cpp sidecar lifecycle (`llm_sidecar.rs`), model manager (`model_manager.rs`), persisted settings (`settings.rs`)
