# PROJECT BRIEF — Local-AI Whiteboard + Notes

> Accurate description of the project **as it exists now**, derived from reading the
> code, config files, lockfiles, and re-running the test suites on 2026-12-15.
> Anything partial, stubbed, untested, or unknown is labelled as such.
> Companion docs in-repo: `FEATURES.md` (30-feature audit table), `README.md` (user-facing).

---

## 1. OVERVIEW

### What it is

A Windows desktop app combining an infinite whiteboard canvas (Excalidraw) with a
per-board Markdown note, local full-text search, and AI actions powered by a
**locally running LLM** (llama.cpp `llama-server` + a downloaded GGUF model). There
is no account, no cloud backend, and no telemetry code in the repo. The only network
traffic after setup is loopback HTTP to the local sidecar (`127.0.0.1:<ephemeral port>`),
plus the one-time model download from Hugging Face.

### Who it's for

A single local user who wants whiteboard/notes that never leave their machine, with
AI help (clustering, summarizing, flowcharting, rewriting, Q&A over notes) that also
stays on-device. It is a personal/local tool: one OS user profile, one data folder,
one model. Multi-user, sync, and collaboration are **not** present in any form.

### Principles (as implemented, not aspirational)

| Principle | How it shows up in code |
|---|---|
| Offline-first | After the one-time model download (catalog entry of the user's choice; e.g. Qwen3-4B ≈2.5 GB or Bonsai 2 27B ≈8.3 GB), all AI calls go to `127.0.0.1`; Ask falls back to extractive snippets if the LLM is down. The only other network code is the model download itself (`model_manager.rs`). |
| AI proposes, human applies | Every AI action first computes a `ProposedChange` **without applying it**; a preview modal shows counts/before-after; Accept applies atomically as one undoable step (§3.4, §7). |
| Local data ownership | Everything lives in one app-data folder: SQLite DB, settings, model, logs, pidfile (§5.2). Export/backup (JSON/ZIP/MD) is the portability story. |
| Privacy options | Optional whole-DB encryption (custom PBKDF2 scheme, §3.3) with the decrypted DB held only in memory; per-launch random API token for the sidecar; CSP locked down (§3.3). |

### Current state

| Item | Value |
|---|---|
| Version (package.json, Cargo.toml, tauri.conf.json) | `0.1.0` (all three agree) |
| Identifier | `com.diego.whiteboard` |
| Last commit | `7d72265179a4de9c3dda56513e9bcb16f171d0d2` — "feat: native save dialogs, resumable model download, rewrite echo retry, encrypted-db .bak rotation" (2026-12-15) |
| Build targets | Windows x64 only (tested). Tauri bundle targets: `"all"` (produces NSIS + MSI on this machine). |
| Installers built | NSIS `whiteboard_0.1.0_x64-setup.exe` — **32.37 MiB**; MSI `whiteboard_0.1.0_x64_en-US.msi` — **43.26 MiB** |
| Installed app exe | 24,071,168 bytes |
| Bundled sidecar | `llama-server` stub exe 10,240 bytes + 30 DLLs totalling 62,869,504 bytes (in `resources/`) |
| Model (downloaded at runtime, not bundled) | Ternary-Bonsai-2.5-27B Q2_0 7,673,194,848 bytes + mmproj-Q8_0 629,246,976 bytes on user disk (active model `bonsai-25-27b`) |
| Feature checklist | 29/30 DONE, 1 BLOCKED (voice notes); Skills rows 31–38 DONE (unit-verified; Math path also LIVE-verified) — see §6 / `FEATURES.md` |
| Tests | 448 frontend (38 files) + 58 Rust, all passing; clippy clean (AI Co-Pilot v2 Stage 6, 2026-12-16). |

---

## 2. TECH STACK

Versions below are the **resolved** versions from `package-lock.json` / Cargo metadata
(spec ranges from the manifests are one column over where they differ).

### 2.1 Frontend (npm)

| Package | Spec in package.json | Resolved | License | Why it's there |
|---|---|---|---|---|
| react / react-dom | `^19.1.0` | 19.3.1 | MIT | UI runtime |
| @excalidraw/excalidraw | `^0.18.1` | 0.18.1 | MIT | Infinite canvas: elements, tools, undo-inside-canvas, export helpers (`exportToBlob`, `exportToSvg`, `convertToExcalidrawElements`) |
| zustand | `^5.1.0` | 5.1.0 | MIT | Single board store (§4.3) |
| zod | `^4.6.7` | 4.6.7 | MIT | Runtime validation of LLM JSON output + backup imports |
| react-markdown + remark-gfm | `^10.1.0` / `^4.0.1` | 10.1.0 / 4.0.1 | MIT | Note preview (GFM tables, task lists, code) |
| jspdf (dynamic import) | `^4.2.1` | 4.2.1 | MIT | PDF export only (lazy-loaded so it isn't in the initial bundle) |
| jszip (dynamic import) | `^3.10.2` | 3.10.2 | MIT **OR** GPL-3.0-or-later | ZIP backup structure. **Note:** dual-licensed; the repo takes the MIT side by implication (no legal review recorded). |
| mathjs | `^12.4.3` | 12.4.3 | Apache-2.0 | Skills Math skill: restricted instance (`create(all,{number:"number",epsilon:1e-9})`) for evaluate/solve/units/plot — real arithmetic instead of model mental-math |
| katex | `^0.16.47` | 0.16.47 | MIT | Math skill LaTeX rendering (`renderToString`, throwOnError=false) |
| tailwindcss + @tailwindcss/vite | `^4.3.5` | 4.3.5 | MIT | Styling; Tailwind **v4 CSS-first** (no `tailwind.config.*`; dark variant via `@custom-variant dark` in `App.css`) |
| @tauri-apps/api | `^2` | 2.13.0 | Apache-2.0 OR MIT | `invoke`, events, path APIs |
| @tauri-apps/plugin-dialog | `^2.9.0` | 2.9.0 | MIT OR Apache-2.0 | Native Save dialogs for all exports |
| @tauri-apps/plugin-fs | `^2.8.0` | 2.8.0 | MIT OR Apache-2.0 | Writing export files at dialog-chosen paths |
| @tauri-apps/plugin-opener | `^2` | 2.7.3 | MIT OR Apache-2.0 | Registered; `opener:default` capability granted |
| vite / @vitejs/plugin-react | `^8.0.16` / `^6.0.2` | 8.4.3 / 6.3.1 | MIT | Dev server (port 1420) + bundler |
| typescript | `~6.0.3` | 6.0.3 | Apache-2.0 | Strict mode, `noUnusedLocals/Parameters` |
| vitest | `^5.1.2` | 5.1.2 | MIT | Frontend unit tests (node environment, no DOM) |
| eslint + typescript-eslint + @eslint/js | `^10.x` / `^8.76.0` | 10.17.0 / 8.76.0 / 10.0.1 | MIT | `npm run lint` = `eslint src && tsc --noEmit` |

### 2.2 Rust backend (Cargo, edition 2024)

| Crate | Spec | Resolved (direct use) | License | Why |
|---|---|---|---|---|
| tauri | `"2"` | 2.13.1 | Apache-2.0 OR MIT | Desktop shell, IPC, window |
| tauri-build (build-dep) | `"2"` | 2.8.1 | Apache-2.0 OR MIT | `build.rs` is the stock 3-line Tauri build script |
| tauri-plugin-dialog / -fs / -opener | `"2"` | 2.9.0 / 2.8.0 / 2.7.3 | MIT OR Apache-2.0 | Match the npm plugins |
| tauri-plugin-shell | `"2"` | 2.6.0 | MIT OR Apache-2.0 | **Flag:** crate + Rust registration exist, but there is no npm package and no `shell:*` capability — the sidecar is spawned with `std::process::Command`, not this plugin. Effectively dead registration. |
| rusqlite | `"0.32"` | 0.32.1 | MIT | SQLite access; features `bundled` (compiles SQLite amalgamation) + `serialize` (in-memory DB serialize/deserialize for encryption). `libsqlite3-sys` 0.30.1 beneath it. |
| serde / serde_json | `"1"` | 1.0.230 / 1.0.157 | MIT OR Apache-2.0 | Settings/DTO (de)serialization |
| reqwest | `"0.12"` | 0.12.28 (also 0.13.5 in tree via other deps) | MIT OR Apache-2.0 | Blocking HTTP: model download in Rust; health/metrics polls to sidecar. Feature `blocking` only. |
| getrandom | `"0.3"` | 0.3.4 | MIT OR Apache-2.0 | CSPRNG: encryption salt/nonce, sidecar API token |
| sha2 | `"0.10"` | 0.10.9 | MIT OR Apache-2.0 | SHA-256 for model checksum, token derivation, hand-rolled HMAC/PBKDF2 in `enc.rs` |

Release profile (`Cargo.toml`): `lto = true`, `codegen-units = 1`, `opt-level = "s"`,
`panic = "abort"`, `strip = true`.

**Project license: none.** There is no LICENSE file anywhere in the repo, and neither
manifest has a `license` field. `Cargo.toml` `authors = ["you"]` is the unmodified
Tauri template placeholder. This needs a decision before any redistribution (§12).

### 2.3 Bundled llama.cpp (sidecar) and model

| Item | Value |
|---|---|
| Binary | `llama-server` (upstream Windows x64 build). The `.exe` in `binaries/` is 10,240 bytes because upstream llama.cpp's Windows `llama-server.exe` is a small launcher stub that loads `llama-server-impl.dll` (present alongside 29 other DLLs). |
| Version (verified by running `--version` 2026-12-15) | `version: 1.1.1-dev (build 13269, commit 467be7e23)`, `built with Clang 22.1.8 for Windows x86_64` |
| How obtained | `scripts/fetch-llama.ps1` downloads from `https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/<Tag>`; default `-Tag b13269`, `-Variant vulkan` (default) / `cpu` / `cuda`. Asset names: `llama-<tag>-bin-win-vulkan-x64.zip`, `...-cpu-x64.zip`, or cuda `...-cuda-13.5-x64.zip` + `cudart-llama-bin-win-cuda-13.5-x64.zip`. |
| Backend capability of the shipped DLL set | Vulkan (`ggml-vulkan.dll`) **and** CPU (`ggml-cpu-*.dll` ×13 micro-arch variants, `ggml-rpc.dll`, `libomp.dll`). Which backend llama-server actually uses at runtime depends on the machine + `-ngl` setting; not recorded anywhere. |
| Model | **Catalog** (`model_manager.rs::MODELS`), user-downloaded from Hugging Face; `settings.active_model` picks one (default `qwen3-4b`). Entries: `qwen3-4b` (Qwen3-4B-Instruct-2507 `Q4_K_M` `bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF`, text-only), `bonsai-2-27b` (PrismML Ternary-Bonsai-2-27B `Q2_0` + `Q8_0` mmproj, vision), `bonsai-2-9b`, `bonsai-2-4b` (first-run onboarding default), `bonsai-2-2b`, `qwen25-vl-3b` (Qwen2.5-VL, `Q4_K_M` + `Q8_0` mmproj). Vision specs carry a second `ModelFileSpec`; spawn passes `--mmproj` + `--image-min-tokens 1024` |
| Model size | Per catalog entry; e.g. `qwen3-4b` 2,497,280,736 bytes, `bonsai-2-27b` 7,626,008,928 (main) + 629,246,976 (mmproj) bytes |
| Model SHA-256 (expected, enforced) | Per entry; e.g. `qwen3-4b` `2fde00ce…4464e`, Bonsai 27B main `4f99aed0…70e70e`, mmproj `6807ede6…31903` (full values in code) |
| Model license | **Not recorded in this repo.** Check the upstream Qwen3 license before redistributing the model (the app never bundles it; users download it themselves — see §9). |

`binaries/*` (except `.keep`) and `resources/*.dll` are **gitignored**: a fresh clone
has neither until `fetch-llama.ps1` is run. CI runs the fetch script every build.

---

## 3. ARCHITECTURE

### 3.1 Diagram

```mermaid
flowchart TB
    subgraph WEB["WebView2 window (React 19)"]
        UI["App.tsx + components<br/>Excalidraw canvas · note drawer · 18 components"]
        STORE["Zustand useBoardStore"]
        AILIB["lib/aiClient · aiActions · schemas · aiChange · ask · agent (skills)"]
        UI --> STORE
        UI --> AILIB
        STORE -->|"invoke (api.ts)"| IPC
        AILIB -->|"fetch + Bearer token"| SIDE
    end
    subgraph RUST["Rust core (whiteboard_lib)"]
        IPC["Tauri IPC · 29 commands"]
        DBX["DbState (Mutex) → Db (Mutex&lt;Connection&gt;)"]
        ENC["enc.rs — encrypt/decrypt, .bak rotation"]
        SET["settings.rs — settings.json"]
        MM["model_manager.rs — resumable download"]
        SC["llm_sidecar.rs — spawn / watchdog / orphan cleanup"]
        IPC --> DBX
        IPC --> SET
        IPC --> MM
        DBX -.->|"serialize (encrypted mode)"| ENC
        SET -.-> SC
    end
    UI -->|"invoke"| IPC
    DBX -->|"rusqlite (bundled SQLite + FTS5)"| SQLITE[("whiteboard.db<br/>or whiteboard.db.enc")]
    SC -->|"std::process::Command<br/>127.0.0.1:&lt;ephemeral&gt;"| SIDE["llama-server.exe (stub)<br/>→ llama-server-impl.dll + ggml DLLs"]
    SIDE --> MODEL[("models/*.gguf<br/>2.5 GB, user-downloaded")]
    MM -->|"HTTPS once (Range-resumable)"| HF["huggingface.co"]
```

### 3.2 Process model

**Startup** (`lib.rs::run()` → `.setup()` hook, in order):

1. `resolve_data_dir`: load settings from the **default** app-data dir; if its
   `data_dir` is non-empty (after trim), that custom dir is the resolved data dir,
   otherwise the default dir. Default on Windows:
   `%APPDATA%\com.diego.whiteboard`.
2. Paths: plain DB = `<dir>/whiteboard.db`, encrypted = `<dir>/whiteboard.db.enc`.
3. Initial `DbState`: if `.enc` **or** `.enc.bak` exists → locked state
   (`db: None`, passphrase `None`); frontend then shows `UnlockModal` and board
   commands return the locked error. Otherwise open plaintext `Db::new(plain)`
   (creates/migrates DB, seeds "Board 1" if empty).
4. `app.manage(SharedDb)`; run `cleanup_orphan` (§3.2.1).
5. Load settings from resolved dir; call `restart_sidecar` — **non-fatal**: failure
   is logged (`eprintln!`) and the app still starts (AI pill shows missing/error).

**Sidecar start** (`restart_sidecar`): pick ephemeral port (`free_port()` binds
`127.0.0.1:0`, falls back to `18080`), generate token, **kill existing child first**,
then `llm_sidecar::spawn`.

**Shutdown** (`RunEvent::ExitRequested | Exit`): `encrypt_db_on_exit` (persist
encrypted DB if a passphrase is set, then delete plaintext files), then kill the
sidecar child. `Sidecar::drop` also kills the child as a backstop.

#### 3.2.1 Orphan cleanup

Written to the **default** app-data dir (not the resolved/custom one) at spawn:
`llama-server.pid` (decimal PID) and `llama-server.log` (sidecar stdout/stderr).

On startup, `cleanup_orphan` checks pidfiles in both the resolved dir and the
default dir. For each readable pidfile: parse PID (>0), verify the process is really
llama-server (`tasklist /FI "PID eq N"` output must contain `"llama-server"` —
guards against PID reuse), then `taskkill /PID N /F` (Windows; `kill` elsewhere).
The pidfile is removed whenever it was readable, even if the name check fails.
Verified live twice (force-kill → orphan → relaunch kills it, new sidecar spawns).

### 3.3 Security model

| Aspect | Implementation |
|---|---|
| Sidecar bind | Always `--host 127.0.0.1` (loopback only), ephemeral port (`free_port()`, fallback 18080; bind-drop-rebind race exists but is benign here). |
| Sidecar auth | Per-launch random 64-hex token passed as `--api-key`; frontend/watchdog send `Authorization: Bearer <token>`. Unauthenticated requests get 401 (verified live). Token obtained by frontend via `llm_info` IPC — any code running in the webview can read it. |
| CSP (tauri.conf.json, the only CSP; `index.html` has no meta CSP) | `default-src 'self'; connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost http://127.0.0.1:*; font-src 'self' data:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; worker-src 'self' blob:` |
| Tauri capabilities (`src-tauri/capabilities/default.json`, the only file) | Window `main` only. Permissions: `core:default`, `opener:default`, `dialog:allow-save`, `fs:allow-write-file`, `fs:allow-write-text-file`, plus `fs:scope` allow-list: `$HOME/**`, `$DESKTOP/**`, `$DOCUMENT/**`, `$DOWNLOAD/**`, `$PICTURE/**`. **No read-fs, no shell, no http, no updater permissions.** (The registered-but-unpermissioned shell plugin is noted in §2.2.) |
| Filesystem writes from frontend | Only via native-save-dialog-chosen paths through plugin-fs (scoped above), plus Rust-side writes inside the data dir. Exports no longer use browser downloads. |
| Encryption design | Custom whole-file scheme in `enc.rs` (§5.3 for format). PBKDF2-HMAC-SHA256 (100k iterations, hand-rolled on `sha2`) → subkeys `enc_key`/`mac_key` via HMAC labels `"wb-enc-v1"`/`"wb-mac-v1"`; HMAC-based keystream XOR; encrypt-then-MAC tag; constant-time tag compare. Decrypted DB is held **only in memory** (SQLite `deserialize`) while running. |
| Encryption known limits | (1) "Basic protection" by design: SQLCipher was evaluated 2026-12-15 and does not build on the reference Windows machine (`bundled-sqlcipher` needs an OpenSSL SDK; vendored-OpenSSL build needs a full Perl — Git's stripped perl lacks `Locale::Maketext::Simple`). (2) Disabling encryption needs **no passphrase re-entry** — anyone using the unlocked app can turn it off. (3) A lost passphrase is unrecoverable (no escrow/reset). (4) Whole-file re-encryption on every persist; crash window ≤30 s of edits (§3.5). (5) `model_exists` checks file presence only — a corrupt/partial model file passes as "exists" (hash is verified only during download). |

### 3.4 Data flow: a typical AI action (Ctrl+K → applied change)

1. User presses **Ctrl+K** (trusted app-level handler in `App.tsx`) → `AiCommandPalette`
   opens listing 4 actions. Clicking one sets busy state; **■ Stop** aborts via an
   `AbortController` (`aiAbortRef`).
2. `handleAiAction(action)` in `App.tsx` gathers inputs (canvas text items and/or the
   note) and calls into `lib/aiActions.ts` (`clusterElements` / `summarizeText` /
   `generateFlowchart` / `rewriteNote`).
3. `runWithRetry` → `llmComplete` (`lib/aiClient.ts`): `POST http://127.0.0.1:<port>/v1/chat/completions`
   with `Authorization: Bearer <token>`, `model: "local"`, `response_format: {type:"json_schema", strict}`.
   Response is parsed and validated with the matching Zod schema; validation failure
   retries up to 2 more times with the error appended to the prompt (§7).
4. The action returns a **`ProposedChange`** (`{label, elements?, note?, summary}`) —
   **nothing has been applied to the canvas or DB yet**.
5. `AiPreviewModal` shows the change: element counts / note char counts
   (`summarizeChange`) and, for note changes, before/after text. User clicks
   **Accept change** or **Reject (Esc)**.
6. On Accept (`applyAiPreview`): push the pre-change `BoardSnapshot` onto the app
   `UndoStack` (capacity 50) → `updateScene({elements})` and/or `saveNoteNow(note)` →
   flush the debounced canvas save. Result: one undoable step covering canvas+note.
   On Reject/Esc: board untouched.
7. Autosave then persists via `save_canvas`/`save_note` IPC (500 ms debounce, §3.5);
   Rust auto-snapshots history (throttled 60 s) as saves land.

**Skills path (same preview flow):** the Skills bar (`SkillsBar.tsx`, sidebar chip
`✨ Auto/Math & science/...`) runs a skill from `src/lib/agent/` (registry → router →
orchestrator → skill → verifier, §7.5). The skill returns a `SkillResult`
(`change?: ProposedChange`, `badge`, `badgeEvidence`, `repairs`) and the *same*
`AiPreviewModal` + Accept flow applies it as one undoable step. Skills receive an
injected `llm` callback (`llmComplete`, temp 0.4) and, for Code, an injected sandbox
(`createCodeSandbox()` Worker) — never imported directly — so skills are unit-testable
with a FakeLLM. Note/canvas/selection text is untrusted data: writing/study verifiers
check quoted/cited passages exist verbatim in the source before VERIFIED.

### 3.5 Concurrency, autosave, crash behavior

| Topic | Behavior |
|---|---|
| Rust concurrency | `DbState` behind `Arc<Mutex<_>>`; `Db` wraps a single rusqlite `Connection` in a `Mutex`. All DB commands serialize on that lock (`with_db`). Sidecar child is `Arc<Mutex<Option<Child>>>`; watchdog runs on its own thread polling health/metrics. Model download runs in `spawn_blocking` with progress events throttled to ≥200 ms. |
| Canvas autosave | 500 ms debounce after last change (`scheduleSaveCanvas`); serializes elements **and** image files (`serializeCanvas`). "Saved" toast flashes 1200 ms after each successful save. |
| Note autosave | 500 ms debounce (`scheduleSaveNote`). Pending saves flush on board switch and on Ctrl+S (`flushPending`). |
| Metadata (tags/backlinks) refresh | 700 ms debounce after note edits. |
| History snapshots | Auto-snapshot on save, throttled to 1 per 60 s per board, skipped if identical to latest; max 50 kept per board (§5.1). |
| Chat history (v5) | AI chat conversations/messages live in `chat_conversations`/`chat_messages` (AI Co-Pilot v2 Stage 2). Chat is **not** history-snapshot content — snapshots remain canvas+note only, so restores never replay or erase chats. Permanent board delete cascades chats away; trash (soft delete) keeps them. Whole-DB encryption covers them automatically. Backups v2 carry chats additively (matched by board name on import). |
| Ink transcriptions (v6) | Cached vision readings of clustered freedraw handwriting in `ink_transcriptions` (AI Co-Pilot v2 Stage 3): `group_hash` (SHA-256 of rounded stroke points) PK, FK CASCADE from boards. A user correction (`corrected_text`, set from the canvas InkOverlay editor) overrides the model reading everywhere and is preserved across re-transcriptions. Like chats, not snapshot content. |
| Diagram specs (no DB change) | AI Co-Pilot v2 Stage 4 drawing is stateless: the model emits a `DiagramSpec` (Zod, 21 kinds) under server grammar; deterministic layout/render produces ordinary canvas elements (formula/illustration images ride `ProposedChange.files` and persist in the canvas JSON `files` map like pasted images). No schema bump; history snapshots/backups unchanged. Live-verified defects fixed in-stage: llama.cpp grammar rejects nested `$defs`/`prefixItems` (merged/converted in `types.ts`), Excalidraw conversion drops arrow bindings (`restoreArrowBindings`), MathJax `version.js` eval vs CSP (Vite `PACKAGE_VERSION` define). |
| Math engine / solver (no DB change) | AI Co-Pilot v2 Stage 5 verified solving is stateless: pure CAS core `mathCore.ts` (exact rational arithmetic, polynomial solve/factor, calculus, matrix, units/dimensions, stats/finance/chemistry/dates) runs in a Web Worker via `mathEngine.ts` (10 s timeout, terminate-on-hang + respawn, in-process fallback). `solver.ts` checks each step by sampled equivalence/root-sets, classifies mistakes (distribution/sign-flip/dropped-term/arithmetic), repairs drafts ≤3 with engine counterexamples; final answers are substitution-verified and the verifier may only downgrade. Canvas answers are stacked Stage 4 formula elements with a boxed final answer; note answers append-only. Handwriting problems use Stage 3 ink transcriptions and are refused until the reading is confirmed/corrected. Per-model thinking toggle + reasoning budget wired through `aiClient` (`chat_template_kwargs`, `max_tokens` cap). `qa/math60.json` engine-only accuracy 60/60. No schema bump; snapshots/backups unchanged. |
| Slide decks (no DB change) | AI Co-Pilot v2 Stage 6: strict DeckSpec JSON (title/slides/quiz) → deterministic 1280×720 frames in a row via `copilot/slides.ts` (content bound as frame children); PresentationMode order = x order and PDF export are unchanged. Speaker notes and quiz answers append to the note (append-only; answers never on slides); shorter/longer follow-ups clamp the spec; diagram/plot fields render as captions. |
| Research (no DB change) | Offline synthesis across all boards' notes: deterministic paragraph retrieval → structured answer with citations; every citation is verified verbatim against the named board's note — invented ones are stripped/scrubbed and the badge downgraded (skill verifier re-checks, downgrade-only). Question classification gates current-information asks (refused honestly) and computable asks (redirected to Math/Data). |
| Study cards (DB v7) | `migrate_to_v7` adds `study_cards` (board FK CASCADE, UNIQUE(board_id, front), citation, topic, due_at, interval_d, ease, reps) and `study_topics` (board_id, topic, misses). Commands: list cards, list due, save cards (dedupe), update schedule, list/save topics, record miss. Legacy per-board localStorage study state migrates one-time on first Study run; SM-2-lite scheduling + weak-topic tracking live in the skill; cards/topics ride along in backup v2 (`study?`, matched by board name) and in whole-DB encryption. |
| Encrypted-mode persist | After each successful command, at most once per 30 s (`PERSIST_INTERVAL_SECS`), plus on exit. Persist failure is logged only; the command result is unaffected. |
| Crash, unencrypted | SQLite WAL (`journal_mode=WAL`, `busy_timeout=5000`); at most the in-flight debounced save (≤500 ms of edits) can be lost; WAL recovery on next open. Sidecar becomes an orphan → killed by next launch's cleanup (§3.2.1). |
| Crash, encrypted | DB exists only in memory → ≤30 s of edits lost; on disk remain the last good `.enc` (and previous `.bak`). **No plaintext copy is ever written while encryption is on** — verified by directory listing during live QA. |

---

## 4. CODE MAP

### 4.1 Directory tree (important files)

```
whiteboard/
├── index.html                  # Title "Whiteboard — Local AI Notes"; mounts /src/main.tsx
├── package.json / package-lock.json
├── vite.config.ts              # React + Tailwind v4 plugins; port 1420 strict; "@" → src/
├── vitest.config.ts            # node env; "@" alias (via import.meta.dirname — differs from vite.config's __dirname)
├── tsconfig.json / tsconfig.node.json
├── eslint.config.js            # flat config; no-explicit-any off
├── FEATURES.md                 # 30-feature audit table (status + evidence)
├── README.md                   # user-facing docs
├── PROJECT_BRIEF.md            # this file
├── scripts/
│   └── fetch-llama.ps1         # Downloads llama.cpp Windows build → binaries/ + resources/
├── .github/workflows/build.yml # CI: fetch sidecar, lint, test, cargo test+clippy, build
├── public/vite.svg             # favicon (referenced by index.html)
├── src/
│   ├── main.tsx                # Renders <App/> in StrictMode; sets EXCALIDRAW_ASSET_PATH="/"
│   ├── App.tsx                 # Main wiring: layout, autosave, keyboard, exports, AI handler, modals (~1285 lines)
│   ├── App.css                 # Tailwind v4 import, .dark variant, .wb-btn/.wb-modal, focus styles, .wb-md
│   ├── store/useBoardStore.ts  # Zustand board/trash store (§4.3)
│   ├── lib/
│   │   ├── agent/                  # Skills framework (§7.5): types/registry/router/orchestrator/classify/continue/custom, skills/{math,writing,data,study,code}, codeSandbox(+Worker), __tests__/ + skills/__tests__/ (incl. skillsEval.test.ts reading qa/skills_eval.json)
│   │   ├── api.ts              # Typed IPC client: 27 methods + shared TS types
│   │   ├── aiClient.ts         # llm_info fetch; llmComplete (JSON schema); llmStream (SSE)
│   │   ├── aiActions.ts        # 4 AI actions, prompts, runWithRetry, rewrite echo detection
│   │   ├── schemas.ts          # Zod schemas + strict JSON Schemas for llama.cpp
│   │   ├── aiChange.ts         # ProposedChange, BoardSnapshot, UndoStack (cap 50), summarizeChange
│   │   ├── ask.ts              # Ask-your-notes retrieval helpers + extractive fallback
│   │   ├── backup.ts           # Backup schema (version 1), MD export/import, JSON parse
│   │   ├── exportBoard.ts      # safeFilename, fitRect (PDF page fit)
│   │   ├── canvasElements.ts   # Excalidraw skeletons: sticky/frame/bound arrows/templates/presentation/serialize
│   │   ├── markdown.ts         # toggleCheckbox, countChecklists, wikilinksToMarkdown
│   │   ├── backlinks.ts        # [[wikilinks]], resolve, backlinks, hashtags
│   │   ├── shortcuts.ts        # SHORTCUTS registry (11 entries) + chord detectors
│   │   ├── theme.ts            # resolveTheme (light/dark/system), wb-theme storage
│   │   ├── perf.ts             # 1000-element stress generator + benchmark steps
│   │   ├── confirm.ts          # confirmAsync(): promise-based in-app confirm (wb:confirm event)
│   │   └── useFocusTrap.ts     # Tab trap + focus restore for dialogs
│   ├── components/             # 19 components (§4.4)
│   └── lib/__tests__/          # vitest files for lib modules (see §8.1 for counts)
└── src-tauri/
    ├── Cargo.toml / Cargo.lock / build.rs (stock)
    ├── tauri.conf.json         # id com.diego.whiteboard, 0.1.0, CSP, bundle config
    ├── capabilities/default.json
    ├── binaries/               # llama-server stub exe (triple-suffixed) + 30 DLLs [gitignored]
    ├── resources/              # same 30 DLLs for installers [gitignored *.dll]
    ├── icons/                  # 32/128/256 png, icns, ico (Tauri template set)
    └── src/
        ├── main.rs             # windows_subsystem=windows; calls whiteboard_lib::run()
        ├── lib.rs              # 29 IPC commands, DbState, setup/shutdown, encryption orchestration
        ├── db.rs               # SQLite schema, migrations, FTS5, history, tags/trash
        ├── enc.rs              # custom encryption (PBKDF2/HMAC), file format WBENC1
        ├── llm_sidecar.rs      # spawn args, token, watchdog, pidfile, orphan cleanup
        ├── model_manager.rs    # resumable GGUF download, SHA-256, disk-space check
        ├── settings.rs         # Settings struct/defaults/clamping, settings.json IO
        └── hardware.rs         # choose_ngl(): WHITEBOARD_NGL env else 99
```

### 4.2 Tauri IPC commands (29, in `generate_handler!` order)

All return `Result<T, String>` unless noted. "Locked" = when the encrypted DB is
unlocked-not-yet (`db: None`), DB commands return
`"database is locked: enter your encryption passphrase to unlock"`.

| # | Command | Inputs | Returns | Purpose |
|---|---|---|---|---|
| 1 | `list_boards` | — | `Vec<Board>` | Live (non-trashed) boards |
| 2 | `create_board` | `name: String` | `Board` | Create board + empty note + FTS row |
| 3 | `rename_board` | `id: i64, name: String` | `()` | Rename board + its FTS `board_name` |
| 4 | `delete_board` | `id: i64` | `()` | Permanent delete (FTS, history, canvas, note, board) |
| 5 | `trash_board` | `id: i64` | `()` | Soft-delete (`deleted_at = now`) |
| 6 | `restore_board` | `id: i64` | `()` | Clear `deleted_at` |
| 7 | `list_trash` | — | `Vec<Board>` | Trashed boards, newest first |
| 8 | `set_board_tags` | `id: i64, tags: Vec<String>` | `Vec<String>` | Sanitize (trim, strip `#`, lowercase, `[a-z0-9-_]` only, dedupe, max 20) + store; returns applied |
| 9 | `list_note_texts` | — | `Vec<NoteText>` | All live boards with note content + tags (backlinks/Ask fallback) |
| 10 | `create_snapshot` | `board_id: i64, label: String` | `i64` | Manual history snapshot; `-1` if unchanged |
| 11 | `list_history` | `board_id: i64` | `Vec<HistoryEntry>` | Lightweight entries (LIMIT 100, newest first) |
| 12 | `get_history` | `id: i64` | `HistorySnapshot` | Full canvas JSON + note text |
| 13 | `restore_history` | `id: i64` | `i64` (board_id) | Snapshots current state first (`"before-restore"`), then restores |
| 14 | `get_canvas` | `board_id: i64` | `Option<String>` | Canvas JSON or null |
| 15 | `save_canvas` | `board_id: i64, json: String` | `()` | Upsert canvas (triggers auto-snapshot check) |
| 16 | `get_note` | `board_id: i64` | `String` | Note content (`""` if no row) |
| 17 | `save_note` | `board_id: i64, content: String` | `()` | Upsert note + FTS (triggers auto-snapshot check) |
| 18 | `search` | `query: String` | `Vec<SearchHit>` | FTS5 search with `<b>`-highlighted snippets (max 20) |
| 19 | `db_locked` | — | `bool` (not Result) | True while encrypted DB is locked |
| 20 | `unlock_database` | `passphrase: String` | `()` | Decrypt `.enc`/`.bak` → in-memory DB; removes plaintext files |
| 21 | `set_encryption` | `passphrase: String` (≥8 chars) | `Settings` | Enable/change encryption (writes `.enc` before settings, no data-loss window) |
| 22 | `disable_encryption` | — | `Settings` | Write plaintext DB, delete `.enc`/`.bak`, clear enc settings. **No passphrase required.** |
| 23 | `restart_llm` | — | `()` | Kill + respawn sidecar with current settings (StatusPill ↻ button invokes directly) |
| 24 | `llm_info` | — | `(u16, String)` | Current `(port, token)` for the frontend |
| 25 | `get_settings` | — | `Settings` | Load from resolved dir (defaults on any failure) |
| 26 | `save_settings` | `settings: Settings` | `SaveSettingsResult {settings, restart_error}` | Clamp, preserve stored enc fields if omitted, save (+mirror), restart sidecar (error captured, not propagated) |
| 27 | `download_model` | — | `()` (async) | Resumable model download (§2.3); emits `model:download-progress`; restarts sidecar after |
| 28 | `model_exists` | — | `bool` (not Result) | Model file present (existence only, no hash check) |
| 29 | `model_info` | — | `ModelInfo {path, exists, file, part_bytes}` | Sidebar download card state |

Frontend events (Rust → webview): `llm:status` `{state, port, tokens_per_sec, message}`
(states: `loading`/`ready`/`error`/`missing-model`), `model:download-progress`
`{downloaded, total}`.

### 4.3 Zustand store (`src/store/useBoardStore.ts`)

State: `boards: Board[]`, `trash: Board[]`, `activeId: number | null`, `loading: boolean`.
Actions: `load()` (list_boards), `create(name)`, `rename(id, name)`, `remove(id)`
(soft-delete → trash), `loadTrash()`, `restore(id)`, `permanentDelete(id)`,
`setTags(id, tags) → string[]`, `setActive(id)`. Everything else (canvas, note,
settings, AI) lives in component state/refs in `App.tsx`, not Zustand.

### 4.4 Components (`src/components/`, 19 files)

| Component | Purpose |
|---|---|
| `AiCommandPalette.tsx` | Ctrl+K palette: 4 AI actions, busy/Stop state (`role=dialog`) |
| `AiPreviewModal.tsx` | Proposed-change preview; Accept/Reject(Esc); autofocused Accept |
| `AskPanel.tsx` | Ask-your-notes: FTS-first retrieval, streaming answer, Stop, source list |
| `BacklinksPanel.tsx` | Outgoing/missing `[[links]]` + linked-from list for active board |
| `ConfirmDialog.tsx` | The single in-app confirm (alertdialog); Cancel autofocus, Esc/backdrop = false |
| `HistoryModal.tsx` | Snapshot list + manual snapshot + restore (confirm-gated) |
| `ModelDownload.tsx` | Sidebar model card: Download/Resume/Retry states from `part_bytes` |
| `NotePreview.tsx` | react-markdown GFM preview; interactive checkboxes write back |
| `OnboardingModal.tsx` | First-run model explanation/download (once, `wb_onboarded` localStorage) |
| `PerfModal.tsx` | Load time, heap, live element count, 1000-element benchmark |
| `PresentationMode.tsx` | Full-screen frame stepping (arrows/space/Esc) |
| `QuickCapture.tsx` | Ctrl+Shift+N capture; Ctrl+Enter saves a new board |
| `SettingsModal.tsx` | ngl/threads/ctx/theme/data-dir/encryption controls + Custom AI skills editor (§7.5) |
| `SkillsBar.tsx` | Skills chip (`✨ <label>`) + AI Skills dialog: Auto/General/skill radios, 6 mode radios, "Continue where I stopped", request input |
| `ShortcutsHelp.tsx` | Shortcut registry table (Ctrl+/) |
| `StatusPill.tsx` | AI status pill (state + tok/s) and ↻ restart button |
| `TemplatesModal.tsx` | 5 board templates picker |
| `TrashModal.tsx` | Trashed boards: Restore / Delete forever (confirm-gated) |
| `UnlockModal.tsx` | Startup passphrase prompt (no dismiss) when DB locked |

All 14 modal/dialog components use `useFocusTrap` (Tab cycles inside, focus restored on close) and
`role="dialog" aria-modal` (ConfirmDialog/UnlockModal use `role="alertdialog"`); the 4 non-modal
components (`BacklinksPanel`, `ModelDownload`, `NotePreview`, `StatusPill`) don't trap focus.

### 4.5 AI action pipeline (summary; details in §7)

`aiActions.ts` exports `runWithRetry(prompt, jsonSchema, zodSchema, max=2, signal?, opts?)`
— up to **3 attempts** total (initial + 2 retries), each retry appends
`Previous output failed validation: <err>. Fix and return valid JSON.` Abort is
checked between attempts and surfaces as `"AI request cancelled."`.
`aiChange.ts`: `BoardSnapshot {elements, files, note}`; `ProposedChange {label, elements?, note?, summary}`;
`UndoStack` (capacity 50, deep-clone on push/undo/redo, new push clears redo, board
switch clears the stack in `App.tsx`). The Skills agent (§7.5) sits beside this pipeline:
`createAgent({llm, sandbox})` in `lib/agent/index.ts` (wired in `App.tsx` via `useMemo`,
rebuilt when custom skills change) returns `{registry, router, orchestrator, skills}`;
skill results reuse the same `ProposedChange` preview/Accept path.

---

## 5. DATA MODEL

### 5.1 SQLite schema (`db.rs::migrate`, verbatim)

```sql
CREATE TABLE IF NOT EXISTS boards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE TABLE IF NOT EXISTS canvas_snapshots (
    board_id INTEGER PRIMARY KEY,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    FOREIGN KEY(board_id) REFERENCES boards(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS notes (
    board_id INTEGER PRIMARY KEY,
    content TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    FOREIGN KEY(board_id) REFERENCES boards(id) ON DELETE CASCADE
);
CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
    board_id UNINDEXED,
    board_name,
    note_text,
    tokenize='porter'
);
CREATE TABLE IF NOT EXISTS board_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id INTEGER NOT NULL,
    canvas_json TEXT NOT NULL DEFAULT '',
    note_text TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL DEFAULT 'auto',
    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    FOREIGN KEY(board_id) REFERENCES boards(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_history_board ON board_history(board_id, created_at);
```

- **Migrations:** versioned via `PRAGMA user_version` (`SCHEMA_VERSION` in
  `db.rs`, currently **7**). `migrate()` chains `migrate_to_v1`…`migrate_to_v7`,
  each gated on `version < k`, idempotent (`CREATE TABLE/INDEX IF NOT EXISTS`),
  and stamping `user_version` at the end: v2 `images`, v3 compressed history,
  v4 `board_links`, v5 chat tables, v6 `ink_transcriptions`, v7 study tables.
  (Earlier additive ALTERs — `boards.tags`, `boards.deleted_at` — landed in the
  v1 baseline batch; new work follows the `migrate_to_vN` pattern.)
- **Seed:** if `boards` is empty after migration, inserts board `"Board 1"` with an
  empty note row and FTS row.
- **FTS5:** `search_fts(board_id UNINDEXED, board_name, note_text, porter)`. No
  triggers — Rust maintains FTS rows manually on create/rename/delete/note-save/
  history-restore. Search sanitizes the raw query to ≤16 alphanumeric prefix terms
  joined as `"term"*` OR-expressions, uses `snippet(search_fts,2,'<b>','</b>','...',12)`,
  `ORDER BY rank LIMIT 20`, and excludes trashed boards (`deleted_at IS NULL`).
- **History:** `HISTORY_KEEP_PER_BOARD = 50`, `HISTORY_AUTO_THROTTLE_SECS = 60`;
  `list_history` LIMIT 100. Labels: `"auto"` (autosave), `"before-restore"`, or the
  caller-supplied label from `create_snapshot`.
- **Connection pragmas:** `journal_mode=WAL; foreign_keys=ON; busy_timeout=5000`
  (file DB). In-memory (encrypted) DB: `foreign_keys=ON; busy_timeout=5000` only.
- **Serialize path** (encryption): `wal_checkpoint(TRUNCATE)` + `journal_mode=DELETE`
  first (a WAL-format image cannot be deserialized — `SQLITE_CANTOPEN`), then
  `conn.serialize(Main)`; restore via `sqlite3_malloc64` + `deserialize`.

DTOs (serde): `Board{id,name,tags[],deleted_at?}`, `SearchHit{board_id,name,snippet}`,
`NoteText{board_id,name,content,tags[]}`, `HistoryEntry{id,board_id,created_at,label,canvas_bytes,note_chars}`,
`HistorySnapshot{id,board_id,created_at,label,canvas_json,note_text}`.

### 5.2 Files on disk

Default data dir: `%APPDATA%\com.diego.whiteboard` (custom `data_dir` setting can move
the DB/settings/model; pidfile and llama log **always** stay in the default dir).

| File | Location | Notes |
|---|---|---|
| `whiteboard.db` (+ `-wal`, `-shm`) | data dir | Plaintext SQLite (WAL mode). Absent while encryption is on. |
| `whiteboard.db.enc` | data dir | Encrypted DB (`WBENC1` format, §5.3). |
| `whiteboard.db.enc.bak` | data dir | Previous good encrypted copy (rotation); used as unlock fallback if `.enc` is missing. |
| `settings.json` | data dir **and** mirrored to default dir | Pretty JSON; `Settings` (§6.3). |
| `models/<active model file>` (+ `mmproj` sibling for vision specs) | data dir | Downloaded model from the `model_manager.rs` catalog (e.g. `Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf` 2,497,280,736 bytes, or `Ternary-Bonsai-2-27B-Q2_0.gguf` 7,626,008,928 bytes + `Ternary-Bonsai-2-27B-mmproj-Q8_0.gguf` 629,246,976 bytes). |
| `models/<same>.gguf.part` | data dir | Partial download kept for Range-resume; deleted on SHA mismatch. |
| `llama-server.pid` | **default** app-data dir | Sidecar PID (decimal text). Removed on clean kill; stale-file cleanup at startup. |
| `llama-server.log` | **default** app-data dir | Sidecar stdout (truncate) + stderr (append). |

Embedded canvas images are **not** separate files: they live inside the canvas JSON
(`files` map) stored in `canvas_snapshots.json` / history rows / backups.

### 5.3 Encryption file format (`enc.rs`)

```
ciphertext_file = "WBENC1" || salt[16] || nonce[16] || ciphertext || tag[32]
master  = PBKDF2-HMAC-SHA256(passphrase, salt, 100_000 iters, 32 bytes)   [hand-rolled, single block]
enc_key = HMAC-SHA256(master, "wb-enc-v1")
mac_key = HMAC-SHA256(master, "wb-mac-v1")
keystream block i = HMAC-SHA256(enc_key, nonce || i.to_be_bytes())   (i = u64 counter from 0)
ciphertext = plaintext XOR keystream
tag = HMAC-SHA256(mac_key, nonce || ciphertext)                       (encrypt-then-MAC, constant-time compare)
```

Salt: 16 random bytes, hex-encoded in `settings.json` (`enc_salt`), **reused across
rewrites** (only the nonce is fresh per encryption). Verifier stored in settings:
`enc_verifier = hex(HMAC-SHA256(mac_key, "wb-verify-v1"))`. Errors are plain strings:
`"wrong passphrase or corrupted encrypted database"` (tag mismatch),
`"not an encrypted whiteboard database (bad header)"`, `"invalid salt length"`.

Write atomicity (`write_encrypted_db`): encrypt → write `whiteboard.db.enc.tmp` +
fsync → if `.enc` exists, copy to `.enc.bak.tmp` + fsync + rename to `.enc.bak` →
rename tmp over `.enc`. Crash at any point leaves old or new copy intact.

### 5.4 Backup / export formats

| Format | Structure | Produced by |
|---|---|---|
| JSON backup | `{app:"whiteboard", version:1, exported_at:<ISO string>, boards:[{name, tags[], canvas:{elements, files?} \| null, note}], skills:[<custom skills>]}` (Zod-validated on import; foreign JSON rejected with readable errors; `skills` is optional with default `[]` so pre-Skills backups still parse; on import custom skills merge by id, imported wins) | `lib/backup.ts` `buildBackup(boards, exportedAt, skills = [])/serializeBackup/parseBackup`; sidebar 💾 JSON (native Save dialog) |
| ZIP backup | `backup.json` (above) + `notes/01-<safe-name>.md`, `02-…` (one readable MD per board) + `README.txt` | JSZip (lazy); sidebar 💾 ZIP |
| Single-board Markdown | Title (H1), tags, note body (`boardToMarkdown`) | Sidebar MD export; import parses title from H1 (else filename) and collects `#hashtags` |
| PNG / SVG / PDF | Excalidraw `exportToBlob` / `exportToSvg`; PDF via jsPDF landscape-A4 content-fit (`fitRect`) | Sidebar buttons; native Save dialogs; empty-canvas guarded |

Import (`.zip`/`.json`/`.md` file picker) always **creates new boards** and never
modifies existing ones. ZIP import requires `backup.json` at the zip root.

---

## 6. FEATURE INVENTORY

Status/verification reflects the 2026-12-15 audit + follow-up rounds (`FEATURES.md`
is the canonical table). **Unit** = vitest/cargo test; **Live** = exercised in the
installed app via CDP-driven UI automation + DB/file checks.

| # | Feature | Status | Where it lives | Verified | Known issues |
|---|---|---|---|---|---|
| 1 | Infinite canvas, ~1000 elements | DONE | Excalidraw in `App.tsx`; `PerfModal` | Unit (perf) + Live | Perf numbers §8.3 |
| 2 | Stickies/shapes/text/freehand/bound arrows | DONE | `canvasElements.ts` (`boundArrowSkeleton`, `linkBoundElements`) | Unit (bindings both sides, idempotent) + Live | — |
| 3 | Frames/sections | DONE | Insert Frame; templates; `presentationSteps` | Unit + Live | — |
| 4 | Image embeds persisted locally | DONE | `serializeCanvas` (elements+files) in SQLite | Unit (round-trip incl. dataURL) + Live | Images stored as dataURLs inside JSON — large images inflate DB/backups |
| 5 | Templates (5) | DONE | `canvasElements.templateSkeletons`; `TemplatesModal` | Unit (ids/frame/elements/arrows/labels) | Creates a new board per use |
| 6 | Presentation mode | DONE | `PresentationMode.tsx` | Unit (order/deleted/bbox fallback) + Live | — |
| 7 | Export PNG/SVG/PDF | DONE | `exportBoard.ts` + App; plugin-dialog/fs | Unit (fitRect/safeFilename) + Live (native dialogs, real files) | — |
| 8 | Undo/redo (canvas + AI) | DONE | `aiChange.UndoStack`; Excalidraw native in-canvas | Unit (atomic restore, redo invalidation, clone, capacity) + Live | Two undo systems (app-level vs canvas-internal) — documented in help dialog |
| 9 | Shortcuts + help dialog | DONE | `shortcuts.ts`; `ShortcutsHelp.tsx`; App handler | Unit (registry/chords) + Live (trusted key events) | Excalidraw-native canvas shortcuts listed but not all interceptable |
| 10 | Light/dark/system theme | DONE | `theme.ts`; settings `theme`; `.dark` class | Unit (resolveTheme) + Live | Theme kept in two places: settings.json + localStorage `wb-theme` |
| 11 | Markdown editor/preview/checklists | DONE | Drawer Edit/Split/Preview; `NotePreview`; `markdown.ts` | Unit (toggleCheckbox nth-occurrence) + Live | — |
| 12 | `[[wikilinks]]` + backlinks | DONE | `backlinks.ts`; `BacklinksPanel` | Unit (parse/resolve/missing/backlinks) + Live | Links resolve by board **name** (case-insensitive) — renaming a board breaks links to it |
| 13 | Tags + filtering | DONE | `boards.tags`; `set_board_tags`; sidebar filter; `#hashtag` extraction | Unit (Rust sanitize) + Live | — |
| 14 | Full-text search + snippets | DONE | FTS5 `search_fts`; `db.search`; sidebar search UI | Unit (Rust `<b>` highlight assert) | Prefix-term OR matching only (no phrases/ranking tuning) |
| 15 | Version history + restore | DONE | `board_history`; `HistoryModal` | Unit (Rust) + Live (confirm + restore applied, canvas 28→7 observed) | — |
| 16 | Trash/restore/permanent delete | DONE | `deleted_at`; `TrashModal`; in-app confirms | Unit (Rust) + Live (all confirm paths) | — |
| 17 | MD import/export + JSON/ZIP backup | DONE | `backup.ts`; App import/export | Unit (round-trip, foreign-JSON rejection) + Live (native dialogs) | — |
| 18 | Optional DB encryption | DONE (basic/custom) | `enc.rs`; `lib.rs` orchestration; `SettingsModal`/`UnlockModal` | Unit (PBKDF2 vector, tamper, round-trip, .bak rotation) + Live (full enable→unlock wrong/right→disable cycle) | Custom scheme, not SQLCipher (build constraints); disable needs no re-auth; ≤30 s crash loss — §3.3 |
| 19 | Sidecar lifecycle, no orphans | DONE | `llm_sidecar.rs`; pidfile; `cleanup_orphan` | Unit (token/port/pid-parse/metrics) + Live (clean quit, force-kill→orphan→relaunch cleanup ×2) | Watchdog does **not** auto-restart a crashed sidecar (manual ↻ only) |
| 20 | Cluster/Summarize/Flowchart/Rewrite | DONE | `aiActions.ts`; `AiCommandPalette` | Unit (13 tests incl. retry/echo) + Live (all 4: counts DB-verified) | Model weaknesses §7.4 |
| 21 | AI preview + atomic undoable apply | DONE | `handleAiAction` → `ProposedChange`; `AiPreviewModal` | Unit (summarizeChange) + Live | — |
| 22 | Ask your notes w/ citations | DONE | `ask.ts`; `AskPanel` (FTS-first, term-score fallback) | Unit (retrieval/fallback) | Keyword retrieval only — paraphrases miss (§7.3) |
| 23 | Streaming + stop/cancel | DONE | `llmStream` (Ask); AbortSignal through actions; palette ■ Stop | Live (Ask streaming/stop) | Structured actions are request/response (cancel via abort only) |
| 24 | Status/errors/fallbacks | DONE | `StatusPill`; error strings in `aiClient`/`llm_sidecar` | Live | Post-unlock status shows transient `loading…` before settling to `ready` (observed, benign) |
| 25 | Quick capture Ctrl+Shift+N | DONE | `QuickCapture.tsx`; `isQuickCaptureChord` | Unit (chord) + Live (keyboard-only incl. Ctrl+Enter) | In-app only (fires while app focused) |
| 26 | Voice notes (local STT) | **BLOCKED** | — | Not implemented | No whisper binary/model in repo; WebView2 `SpeechRecognition` is cloud-based (breaks offline rule); bundling whisper.cpp + model ≈75–142 MB exceeds the one-download allowance. Unblock path §12. |
| 27 | Settings (ngl/threads/ctx/theme/data dir) | DONE | `SettingsModal`; `settings.rs` | Unit (Rust clamping/legacy load) + Live | Data-dir change applies next launch with a fresh DB (UI warns) |
| 28 | First-run onboarding + model download | DONE | `OnboardingModal`; `ModelDownload`; `model_manager.rs` | Unit (helpers) + Live (Range-resume from seeded 300 MiB `.part` → exact byte count, SHA pass) | — |
| 29 | Accessibility (focus/labels/contrast) | DONE | `useFocusTrap` on all modals; aria labels/roles; `:focus-visible` | Live (CDP trusted Tab cycling in Settings/Onboarding; focus restore) | No DOM unit tests (no jsdom in repo). Canvas a11y is Excalidraw's own. |
| 30 | Performance panel | DONE | `PerfModal`; `lib/perf.ts` | Unit (1000-el generation, finite timing) + Live (numbers §8.3) | Heap via `performance.memory` when WebView exposes it |
| 31 | Skills framework + badges | DONE | `lib/agent/{types,registry,router,orchestrator}.ts`; `SkillsBar.tsx` | Unit (router/orchestrator) + Live (Math path end-to-end, CDP 2026-12-15) | Router heuristic fallback is flagged `fallback:true` in the decision |
| 32 | Math & science skill | DONE | `lib/agent/skills/math.ts` (mathjs + katex) | Unit + Live | Substitution verifier downgrades wrong solutions |
| 33 | Writing & language skill | DONE | `lib/agent/skills/writing.ts` | Unit (FakeLLM) | Live-model run not separately exercised |
| 34 | Data & calculations skill | DONE | `lib/agent/skills/data.ts` | Unit (deterministic) + eval | Verifier recomputes from original note (§7.5) |
| 35 | Study skill | DONE | `lib/agent/skills/study.ts`; `wb_study_<boardId>` | Unit (FakeLLM) + eval | Citations checked vs original note |
| 36 | Code skill + Worker sandbox | DONE | `lib/agent/skills/code.ts`, `codeSandboxWorker.ts` | Unit (FakeSandbox); build emits worker chunk | JS/TS only; other languages UNVERIFIED |
| 37 | Custom skills + Settings editor | DONE | `lib/agent/custom.ts` (`wb_skills`); `SettingsModal.tsx`; backup `skills[]` | Unit (round-trip/merge) | Read/propose tools only, by design |
| 38 | Question classification + Continue | DONE | `lib/agent/classify.ts`, `continue.ts`; App wiring | Unit (continue) | Deterministic/offline classification |
| 39 | Canvas tasks skill | DONE | `lib/agent/skills/canvas.ts`; App converts skeletons + appends in preview flow; `frameSkeleton` children fix (`lib/canvasElements.ts`) | Unit + eval + Live (deploy flowchart → DB) | Creates new elements; rearranging existing canvas text remains Ctrl+K Cluster |

### 6.1 Keyboard shortcuts (complete)

App-level (registered in `shortcuts.ts`, handled in `App.tsx`; Ctrl or Cmd both accepted):

| Keys | Action |
|---|---|
| Ctrl+K | Open AI actions palette |
| Ctrl+Shift+N | Quick capture (new board from title+note) |
| Ctrl+S | Flush pending canvas+note saves now |
| Ctrl+P | Presentation mode |
| Ctrl+/ | Shortcuts help dialog |
| Ctrl+Z | Undo app-level (AI/note) change |
| Ctrl+Y / Ctrl+Shift+Z | Redo app-level change |
| Enter (in search box) | Run full-text search |
| ← → / Space / Esc | Step/exit presentation; Esc closes dialogs & rejects AI preview |
| Ctrl+Enter | Save quick capture |

Inside the Excalidraw canvas, Excalidraw's own shortcuts apply (listed in the help
dialog). Global OS-level capture (while app unfocused) does **not** exist.

### 6.2 Settings (complete, with defaults)

`settings.json` fields (`settings.rs`): load failure → defaults; values clamped on
load and on save (`clamped()`).

| Field | UI label | Default | Clamp / validation | Effect |
|---|---|---|---|---|
| `ngl` | GPU layers (99 = all) | `choose_ngl()`: env `WHITEBOARD_NGL` if parseable, else **99** | 0–999 | Passed as `-ngl` to llama-server |
| `threads` | Threads (0 = auto) | 0 | 0–64 | `--threads` flag omitted when 0 (llama-server auto) |
| `ctx` | Context size | 8192 | 512–131072 | `-c` flag |
| `theme` | Theme | `"system"` | must be `light\|dark\|system`, else reset | App chrome + canvas theme |
| `data_dir` | Data folder (blank = default) | `null` | trimmed-empty → `null` | Resolved at startup from the **default** dir's settings; applies next launch |
| `enc_salt` / `enc_verifier` | (encryption, not a plain setting) | `null` | hex strings, unvalidated | Set by `set_encryption`; preserved across `save_settings` if client omits them |

Quirk: `ngl`/`threads`/`ctx` have no serde defaults — a settings file missing them
fails parsing wholesale and falls back to full defaults (legacy-file test covers the
`{ngl,threads,ctx}`-only case).

---

## 7. AI SYSTEM DETAILS

### 7.1 Transport (`aiClient.ts`)

| | `llmComplete` (structured actions) | `llmStream` (Ask) |
|---|---|---|
| Endpoint discovery | `invoke("llm_info")` → (port, token), cached per call | same |
| Request | `POST http://127.0.0.1:<port>/v1/chat/completions`, `Authorization: Bearer <token>`, `model:"local"`, single user message, `response_format:{type:"json_schema", json_schema:{strict:true, schema}}` | same URL, `stream:true` |
| Temperature | 0.2 default (per-call override) | 0.3 |
| Timeout | 300,000 ms abort | none (abort via Stop only) |
| Errors | Abort → `"AI request cancelled."`; unreachable → message naming the port; HTTP errors surfaced as strings | same categories |

### 7.2 Actions (prompts verbatim from `aiActions.ts`)

All four: `runWithRetry(prompt, jsonSchema, zodSchema, max=2)` = up to 3 attempts;
retry prompt appends `\n\nPrevious output failed validation: <err>. Fix and return valid JSON.`

| Action | Inputs | Prompt (verbatim, `${…}` = interpolated) | Response schema (Zod ⇄ strict JSON Schema) | Post-processing |
|---|---|---|---|---|
| **Cluster & Organize** (`clusterElements`) | Canvas text elements `{id,text}`, capped at `MAX_CLUSTER_ITEMS=60` (extras noted in prompt, left in place) | `Group the following whiteboard text items into named topic clusters. Every item id must appear in exactly one cluster. Use only the ids given.` + optional `\n(Note: N additional items were omitted.)` + `\n\n` + lines `- id=<id>: <text>` | `{clusters:[{name:string, ids:string[]}]}` | Items repositioned into columns at `x = ci*380`, stacked `y` from 120 (+height+24); header text element per cluster at `y=60`, fontSize 24. Unknown ids ignored. |
| **Summarize & Extract Tasks** (`summarizeText`) | Note + canvas texts joined | `Summarize the following notes in 2-4 sentences and extract concrete action items as short tasks.\n\n<text>` | `{summary:string, tasks:string[]}` | Appends `\n\n## Summary\n\n<summary>` + `\n\n### Tasks\n\n- [ ] …` to the note. |
| **Generate Flowchart** (`generateFlowchart`) | Note + canvas texts joined | `Create a simple flowchart from the following text. Give each node a short snake_case id and a short label. x/y are layout hints (rough positions, any numbers are OK).\n\n<text>` | `{nodes:[{id,label,x,y}], edges:[{from,to}]}` | Model x/y ignored for final layout: grid `x=100+(i%3)*290`, `y=100+floor(i/3)*170`, rects 220×80 with labels; bound arrows via `boundArrowSkeleton`+`linkBoundElements`; duplicate/reverse/self edges skipped. |
| **Expand / Rewrite Note** (`rewriteNote`) | Note text | Attempt 1: `Expand and rewrite the following markdown note. Improve clarity and structure, preserve all facts, keep markdown formatting (headings, lists, checkboxes).\n\n<text>` — Attempt 2 (only if echo detected): `The previous rewrite was almost identical to the original, which is not acceptable. Rewrite the note substantially: restructure it with clear markdown headings, expand thin or cryptic parts into full sentences, group related points into lists, and improve transitions — while preserving every fact and keeping markdown formatting (headings, lists, checkboxes). Do not copy the original sentences verbatim.\n\n<text>` at temperature **0.9** | `{text:string}` | Replaces the whole note. Echo detection below. |

**Rewrite echo detection** (`isNearIdentical`): true if whitespace-normalized texts are
equal, or (length ratio ≥0.85 **and** word-set Jaccard similarity ≥0.92). If attempt 2
also echoes → throws `"The AI returned the note almost unchanged even after a retry with
stronger instructions — nothing was applied. …"`. (Small-note edge: judged by normalized
equality only, per code comment.)

**Failure handling (all actions):** empty inputs throw friendly errors before any call
(each action checks); empty model results throw (`"AI returned no clusters"`, etc.);
validation failures retry (above); unreachable sidecar and cancellation produce distinct
error strings shown in the UI; **nothing is applied unless the user Accepts the preview**.

### 7.3 Ask your notes (`ask.ts` + `AskPanel.tsx`)

- **Retrieval:** (1) `api.search(question)` — SQLite FTS5 over board names + notes;
  top hits' notes become sources. (2) If FTS returns nothing: all notes fetched via
  `listNoteTexts`, term-scored locally (`scoreDoc` = total occurrences of tokenized
  question terms, tokens = lowercase alnum, length >2, deduped), score >0 kept, best first.
- **Context:** sources numbered; excerpt radius 600 chars around first term hit
  (`buildAskContext`), joined with `---`.
- **Prompt (verbatim):** `Answer the question using ONLY the sources below. Cite sources as [n] using the source numbers. If the sources do not contain the answer, say so plainly.\n\nQuestion: <q>\n\nSources:\n<context>`
- **Answering:** streamed via `llmStream` (temp 0.3) with Stop button; UI lists the same
  numbered sources (clickable by board).
- **Fallback (LLM unavailable):** `extractiveAnswer` — top-3 scored docs, excerpts
  (radius 160) cited by board name; if nothing scores >0: `"No notes matched your question. …"`.
- **Limits:** keyword/FTS retrieval only (no embeddings/semantics — paraphrased questions
  fail); excerpts truncate long notes; all-notes fallback loads every note into the webview.

### 7.4 Llama-server invocation and known model weaknesses

Flags (verbatim, in order): `--host 127.0.0.1 --port <port> --api-key <token> -m <model> -c <ctx> --parallel 1 --jinja --metrics -ngl <ngl>` plus `--threads <n>` only when `threads > 0`. Vision catalog specs insert `--mmproj <projector file> --image-min-tokens 1024` after `-m <model>` (the token floor is the projector's documented grounding minimum, keeping canvas-screenshot text legible). Defaults: ctx 8192, ngl 99 (env `WHITEBOARD_NGL` override), threads auto. Watchdog: health poll 1 s (ready ≤120 s), then metrics poll 5 s parsing `llamacpp:predicted_tokens_seconds` → tok/s in the status pill; 3 consecutive metric failures → error state (no auto-restart, §6 #19).

**Weaknesses actually observed in live QA (2026-12-15, Qwen3-4B Q4_K_M):**

- Rewrite sometimes returns the note (near-)unchanged — the failure that motivated echo detection + temp-0.9 retry. First verified incident: accept left the DB note byte-identical to the seed; re-run produced a genuine rewrite.
- Flowchart/cluster outputs are usually usable but imperfect (e.g. flowchart labels truncated with newlines mid-phrase; cluster headers occasionally generic). Layout is deterministic code-side, so quality issues are in grouping/labels, not geometry.
- Generation speed on the reference machine: status pill showed **~83–86 tok/s** during QA actions (metrics gauge), model resident ~2.6 GB (16 GB RAM machine, §8.3).

### 7.5 Skills system (`src/lib/agent/`, shipped 2026-12-15)

Layered on Live AI Chat; every skill is offline-first, propose-only (existing
preview/Accept = one atomic undoable step), and badge-labelled
**VERIFIED** (deterministic tool confirmed) / **UNVERIFIED** (model judgment) /
**FAILED-AND-REPAIRED** (first attempt failed validation, retry repaired it),
with quoted `badgeEvidence`.

- **Contract** (`types.ts`): `Skill {id,name,description,detect,systemGuidance,tools,modes,verifier?,run}`,
  `Mode = do|hint|check|explain|practice|outline`, `SkillRunInput {skill,mode,message,context{note,canvasText,selection,boardNames},boardId?,llm?,signal?}`.
  The injected `llm` (app: `llmComplete` temp 0.4; tests: FakeLLM) keeps skills
  free of Tauri imports and unit-testable.
- **Registry** (`registry.ts` + `custom.ts`): built-ins always enabled; custom
  skills (markdown front-matter: `name/description/instructions/examples`, optional
  `id/enabled`; body appended to instructions) persist in `localStorage` key
  `wb_skills`, merge by id on backup import, and are restricted to
  `READ_PROPOSE_TOOLS` (no sandbox/network). Settings UI manages them; JSON backup
  carries an optional `skills[]` (default `[]`).
- **Router** (`router.ts`): model JSON (`RouteSchema`, strict JSON Schema) constrained
  to enabled skill ids + optional mode; any failure falls back to keyword scoring
  with `fallback:true` surfaced in the decision. **Auto** = router picks;
  **General** = no skill (guided to Ctrl+K / Ask notes instead).
- **Orchestrator** (`orchestrator.ts`): runs skill + verifier, echo guard
  (`isNearIdentical` reuse), ask-user-once tracking (`hasAsked/markAsked`).
- **Built-ins**: Math (mathjs restricted instance — solve/evaluate/verify/units/plot/
  equivalent; substitution verifier; katex rendering), Writing (7 tasks; backtick/quote
  fact-preservation check + one echo retry), Data (table/number parsing; real
  total/average/percent/projection/budget; verifier independently recomputes from the
  original note), Study (Q/A/C/T quiz + flashcards + concept map; verbatim-citation
  verifier vs the original note; per-board `wb_study_<id>` state), Code (JS/TS in a
  captive-console Worker, 10 s terminate, 4000-char cap; proposal only after a clean run),
  Canvas tasks (any request → validated JSON ops → deterministic flowchart/mindmap/list/
  columns skeletons with bound arrows and a grouped title frame; `runSkill` converts and
  appends them so preview-apply stays atomic; first-try success is UNVERIFIED — content is
  model judgment — invalid-JSON retry yields FAILED-AND-REPAIRED). With a vision model
  active, Canvas tasks also receives a PNG screenshot of the current canvas
  (`SkillRunInput.imageDataUrl` via `captureCanvasDataUrl`/`exportToBlob`, injected `llmImage`
  callback): do mode is told not to duplicate elements already visible; check mode with an
  image only describes the canvas (UNVERIFIED, no change proposed). AskPanel can likewise
  attach an uploaded image or a "Look at current canvas" screenshot to a question.
- **Classify + Continue** (`classify.ts`, `continue.ts`): deterministic question
  classification (`from-your-notes|computable|general-knowledge|needs-current-information`
  + caveat/how-to-verify) gates the reply framing so notes-grounded answers don't
  overclaim; "Continue where I stopped" detects the stop point, asks ≤once about
  style, then previews a continuation at UNVERIFIED.
- **Injection safety**: note/canvas/file text is untrusted — skills treat it as data
  (quoted passages must exist verbatim; code runs only in the worker sandbox with a
  sealed global surface, no network/FS; custom skills can never declare sandbox tools).
- **Eval**: `qa/skills_eval.json` (60 cases; 10/skill × 6 builtins) + `qa/SKILLS_EVAL.md`; first run found
  and fixed two verifier bugs (study self-referential citation check; data verifier
  upgrading no-change results). Live-model verification: Math end-to-end with Qwen (2026-12-15)
  and Canvas tasks end-to-end incl. Bonsai 2 27B vision screenshots (same day); live runs of
  writing/study/code are still outstanding (§12).

---

## 8. QUALITY STATE

### 8.1 Test inventory

| Suite | Count | Covers | Command |
|---|---|---|---|
| Frontend (vitest, `src/lib/__tests__/` + `src/lib/agent/__tests__/` + `skills/__tests__/`, node env) | **207 tests / 25 files, PASS** (re-run 2026-12-16) | Pre-Skills lib suites (aiActions, aiChange, ask, backup, backlinks, canvasElements, exportBoard, markdown, perf, schemas, shortcuts, theme, jsonText) + agent suites: router (incl. Stage-0 mode-alias/draw-intent regression), orchestrator, continue, custom-skill round-trip, math/writing/data/study/code/canvas skills (incl. 2 canvas-vision tests: check-mode screenshot description, do-mode prefers the image callback), `stage0` regression (Auto flowchart → canvas, writing JSON guard), and `skillsEval` (61 tests executing `qa/skills_eval.json`: 10 cases/skill × 6 builtins with FakeLLM/FakeSandbox) | `npm test` |
| Rust (`cargo test`) | **37 tests, PASS** (re-run 2026-12-15) | As previously inventoried (db/enc/llm_sidecar/model_manager/settings/lib) — count grew since the earlier audit; +1 `normalized_theme` test in the UI-restyling round | `cargo test --manifest-path src-tauri\Cargo.toml` |
| Lint | **PASS** (2026-12-15) | `eslint src && tsc --noEmit` (strict TS). Note: `npm run build` also typechecks tests — the eval test uses `@ts-expect-error` shims for `node:fs` because `@types/node` is not installed | `npm run lint` |
| Clippy | **PASS** (2026-12-15, exit 0) | `cargo clippy -- -D warnings` clean on the current tree/toolchain (the 4 style warnings recorded at audit time no longer occur) | `cargo clippy --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings` |

**Not covered anywhere:** React component/DOM rendering (no jsdom/happy-dom installed —
focus trap and all modals are verified only by live CDP keyboard tests); `App.tsx`
wiring (autosave, export orchestration) has no unit tests; Rust IPC commands have no
integration tests (DB layer is tested directly); the model-download HTTP path is tested
only at helper level (resume verified live, §6 #28); sidecar spawn/watchdog verified
live only; encryption commands (`set/unlock/disable_encryption`) verified live only;
skills' live-model behavior (writing/study/code with real-model output) is covered only
by FakeLLM/FakeSandbox unit tests + the 60-case eval set — the Math path was additionally
LIVE-verified end-to-end (2026-12-15, release build via CDP), as was Canvas tasks including
screenshot vision under Bonsai 2 27B (check-mode description + do-mode stickies, DB-verified). The CDP harness lives in
`qa/drivers/` + `qa/evals/` (§8.2).

### 8.2 Live QA pass

The CDP harness **is** in-repo: `qa/README.md` (driver usage), `qa/drivers/cdp.mjs`,
seed/cleanup snippets in `qa/drivers/` and `qa/evals/`, results in `qa/TEST_REPORT.md`
(re-verify before trusting). Live verification was performed via CDP against installed
and (for Skills) freshly built release binaries and is recorded in `FEATURES.md`. Highlights
counted as covered: all 4 AI actions via Ctrl+K preview/Accept with DB state checks;
native-dialog exports (6 formats); Range-resume download; full encryption cycle;
orphan cleanup (×2); focus-trap Tab cycling; clean-quit sidecar/pidfile checks.

### 8.3 Performance numbers (actually measured)

Measured 2026-12-15 on the dev machine — **i5-13600K, RTX 3060 (+ Intel UHD 770 iGPU), 15.8 GB RAM, Windows**. Which GPU Vulkan actually used was not recorded.

| Metric | Value | How measured |
|---|---|---|
| Document load | 568 ms | PerfModal (`performance` timing) |
| JS heap (WebView2) | ~26 MB | PerfModal (`performance.memory`) |
| 1000-element benchmark (presentation steps + JSON serialize) | 0.19 ms/pass | PerfModal button / `lib/perf` |
| Time-to-boards-loaded | recorded in-app (value not captured in docs) | PerfModal |
| llama-server resident memory (model loaded) | ~2.6 GB | OS process listing |
| App shell working set (pre-WebView children) | ~39 MB | OS process listing |
| Generation speed | ~83–86 tok/s (pill readings during QA) | sidecar `/metrics` gauge via watchdog |
| Model cold load | ~6 s (observed at startup) | live observation |
| llama-server resident memory (Bonsai 2 27B Q2_0 + mmproj loaded) | ~7 GB | OS process listing (2026-12-15) |
| Generation speed (Bonsai 2 27B) | ~31 tok/s (pill reading during LIVE canvas run) | sidecar `/metrics` gauge via watchdog |

Re-measure on other hardware before quoting these anywhere else.

### 8.4 Open bugs, workarounds, technical debt (by severity)

| Severity | Item | Detail |
|---|---|---|
| Medium | Skills live-model eval outstanding (partial) | Writing/study/code skills are verified with FakeLLM/FakeSandbox and the 60-case eval set (`qa/SKILLS_EVAL.md`), but no live-model run per builtin skill has been done for those three; the Math path and the Canvas path (incl. Bonsai 2 27B screenshot vision) were LIVE-verified (2026-12-15). Model-written quiz/rewrite quality under the real sidecar is unmeasured. |
| Low | Voice notes blocked | §6 #26. Needs vendored whisper.cpp build + model + a fetch-script extension. |
| Low | Encryption disable without re-auth | Deliberate/documented trade-off (§3.3), but it is a real security-relevant behavior to revisit. |
| Low | No auto-restart of crashed sidecar | Watchdog reports `error` state; user must click ↻ in the status pill. Startup/`save_settings`/download completion do restart. |
| Low | `tauri-plugin-shell` registered but unusable | No npm pkg, no capability (§2.2). Remove or wire up deliberately. |
| Low | Transient `AI: loading…` after unlock | Observed twice right after correct unlock; settles to `ready`. Cosmetic. |
| Low | Project license/authors unset | No LICENSE; `authors=["you"]`; JSZip dual-license choice unrecorded (§2.1/2.2). |
| Info | `model_exists` = presence only | Corrupt model file passes startup check and fails later at spawn (error path exists: `missing-model`/error states). |
| Info | No updater configured | Despite earlier plans, `tauri.conf.json` has no updater plugin/endpoints/pubkey and no updater crate — updates are manual reinstalls. |
| Info | FTS maintained manually (no triggers) | Any new code path that writes notes/boards must remember to update `search_fts` or search silently drifts. |
| Info | Settings partial-file fallback | Legacy JSON missing `ngl/threads/ctx` resets the whole file to defaults (no per-field serde defaults). |
| Info | Two theme stores | settings.json `theme` and localStorage `wb-theme` both exist (`theme.ts`); keep in sync when touching. |
| Info | `free_port` bind-drop-rebind race | Standard ephemeral-port pattern; another process could claim the port in between (watchdog health timeout would surface it). |

---

## 9. LIMITATIONS AND RISKS

| Area | Reality today |
|---|---|
| Platform support | **Windows x64 only, tested.** Code contains non-Windows cfg branches (`ps`/`kill` orphan cleanup, `free_space → u64::MAX`, no `GetDiskFreeSpaceExW`) that are **untested**. `binaries/` naming is Windows-MSVC-specific; `scripts/fetch-llama.ps1` is PowerShell. macOS/Linux builds do not exist and would need sidecar packaging work (`externalBin` triples, fetch script, pidfile/taskkill equivalents). |
| Untested environments | macOS, Linux, no-GPU machines (CPU-only llama.cpp build exists via `-Variant cpu` but `-ngl 99` default would be wrong there — env override exists), low-RAM machines (<~8 GB: model alone is ~2.6 GB resident), clean machines without WebView2 runtime (Windows 10 needs the Evergreen runtime; Windows 11 ships it). |
| Disk | Needs ~3 GB free for download check + 2.5 GB model + ~62 MB DLLs + DB growth. |
| Release gaps | Installers are **unsigned** (no code-signing config in `tauri.conf.json` → SmartScreen warnings). **No auto-update** (no updater plugin configured). **No crash reporting/analytics** (by design, offline). **No project LICENSE** (§2.2). |
| Model redistribution | The GGUF is downloaded by the user from Hugging Face at first run; the app does not bundle it. Its license terms are not recorded in-repo — do not ship the model inside an installer without checking upstream terms. |
| Data risks | Single-file SQLite DB is the entire library (mitigated by ZIP/JSON backup + history + trash). Encrypted mode loses ≤30 s of edits on crash. Renaming boards breaks `[[wikilink]]` targets (name-based linking). |
| Security posture | Loopback-only sidecar with per-launch token (§3.3). Threats out of scope: other local processes running as the same user (they can read the token via the webview/IPC, read plaintext DB when encryption is off, and disable encryption when unlocked). |

---

## 10. EXTENSION POINTS

Conventions first (observed throughout): TypeScript strict + `noUnused*`; Rust errors
are `Result<_, String>` with sentence-case messages; frontend errors surface via
`showError`/inline state; lib modules are pure where possible and unit-tested in
`src/lib/__tests__/<module>.test.ts` (vitest, node env — no DOM); Rust tests live in
the same file under `#[cfg(test)]`; commits on `main` with `feat:`/`fix:` prefixes
(see `git log`). New IPC = Rust command in `lib.rs` + `generate_handler!` entry +
typed wrapper in `src/lib/api.ts`.

| You want to add… | Exact steps |
|---|---|
| **A new AI action** | 1) Define Zod schema + strict JSON Schema in `src/lib/schemas.ts` (mirror the existing four; all properties required, `additionalProperties:false`). 2) Add the function in `src/lib/aiActions.ts` using `runWithRetry` (prompt verbatim, temperature choice). 3) Add the action id/label/hint to `ACTIONS` in `src/components/AiCommandPalette.tsx`. 4) Handle it in `handleAiAction` in `src/App.tsx`: compute a `ProposedChange` (never apply directly); reuse `captureSnapshot`/preview flow. 5) Tests: add cases to `src/lib/__tests__/aiActions.test.ts` + `schemas.test.ts`. Verify live via Ctrl+K preview/Accept and a DB state check. |
| **A new skill** | 1) Implement `Skill` in `src/lib/agent/skills/<id>.ts` (`detect`, `tools`, `modes`, `run(input)`, optional `verifier` that can only downgrade/repair the badge) using the injected `input.llm`/`boardId` — never import Tauri/aiClient directly. 2) Register in `src/lib/agent/index.ts` `BUILT_IN` (code-style skills with a sandbox: thread the factory through `createAgent`). 3) Add unit tests in `skills/__tests__/<id>.test.ts` (FakeLLM/FakeSandbox) **and** 10 cases in `qa/skills_eval.json` (extend the exact-count shape test in `skillsEval.test.ts` if adding a builtin — currently eight). 4) UI needs no wiring beyond `App.tsx` `runSkill` + `SkillsBar` option lists (driven by the registry). Custom user skills instead go through `custom.ts` parsing + SettingsModal and stay read/propose-only. |
| **A new export format** | 1) Produce bytes/string in `src/lib/exportBoard.ts` (or `App.tsx` for document formats, lazy-import heavy libs like jsPDF/JSZip). 2) Write through the native-dialog helpers in `App.tsx` (`pickSavePath`/`saveBytesViaDialog`/`saveTextViaDialog` — pattern: `save()` dialog → plugin-fs `writeFile`/`writeTextFile`). 3) Add the dialog filter/extension and a sidebar button. 4) **Capabilities:** check `src-tauri/capabilities/default.json` `fs:scope` covers the target folders. 5) Unit-test any pure helpers; verify live that a real file lands via the dialog. |
| **A new template** | Add a `templateSkeletons` entry in `src/lib/canvasElements.ts` (unique ids via `nextUid`/`sanitizeId`, all arrows via `boundArrowSkeleton`+`linkBoundElements`, inside a named frame) and a `TemplateId` + label in `TemplatesModal.tsx`. Tests in `canvasElements.test.ts` assert ≥5 elements, frame presence, arrow endpoints, column labels — extend for yours. |
| **A new setting** | 1) Field on `Settings` in `src-tauri/src/settings.rs` with `#[serde(default…)]`, default in `impl Default`, clamp/validate in `clamped()`, extend Rust tests. 2) Mirror field in the TS `Settings` type (`src/lib/api.ts`). 3) Control in `SettingsModal.tsx` (bound to local state, included in the Save payload). 4) If it must reach the sidecar: thread it through `llm_sidecar::spawn` args and/or `restart_sidecar` (note: `save_settings` already restarts the sidecar). |
| **A new DB migration** | Bump `SCHEMA_VERSION`, add `migrate_to_vN` + a `version < N` branch in `migrate()` in `src-tauri/src/db.rs` (idempotent `CREATE … IF NOT EXISTS`, then stamp `PRAGMA user_version`). If it affects FTS, update every manual FTS-maintenance call site. Add a Rust test that opens a pre-migration-shaped DB (see `migrates_v6_db_adds_study_tables` / temp-file pattern in `db.rs` tests). |
| **A new IPC command** | 1) `#[tauri::command] fn` in `src-tauri/src/lib.rs` (delegate to `with_db` for DB work; return `Result<T,String>`). 2) Add to `generate_handler![…]`. 3) Add typed method + types in `src/lib/api.ts`. 4) Call from UI/store. No capability change needed for app commands (only plugin APIs need capabilities). 5) Rust unit test at the `Db`/module level. |
| **Voice notes (the blocked one)** | Would need: fetch a whisper.cpp Windows build + a ggml speech model via a new `scripts/` fetcher (same gitignore pattern as llama), bundle like `externalBin`/`resources`, record via `MediaRecorder` in the webview, transcribe via a second sidecar-style spawn, store transcript as/into the note. Revisit the one-download allowance (§12) first. |

---

## 11. BUILD, RUN AND RELEASE

### 11.1 Commands

| Purpose | Command | Notes |
|---|---|---|
| Dev (desktop) | `npm run tauri dev` | Runs `npm run dev` (Vite on `http://localhost:1420`, strict port) + Rust shell. **Do not wait on it in automation with short timeouts — builds/runs are slow** (observed 10+ min stalls). |
| Dev (frontend only) | `npm run dev` | Browser at :1420 — but **Tauri IPC does not exist** there; backend flows can't be exercised in a plain browser. |
| Frontend tests | `npm test` | vitest, 190 tests (incl. skills eval set) |
| Rust tests | `cargo test --manifest-path src-tauri\Cargo.toml` | 35 tests. On the reference machine `cargo` is **not on PATH** in fresh shells: `$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"` first. |
| Lint | `npm run lint` | `eslint src && tsc --noEmit` |
| Clippy | `cargo clippy --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings` | PASS (2026-12-15) |
| Production build | `npm run tauri build` | Runs `npm run build` (`tsc && vite build`) then Rust release (`lto`, `opt-level=s`, `strip`) + bundles. Cargo must be on PATH (the Tauri CLI shells out to it). |
| CI-equivalent binary-only build | `npm run tauri build -- --no-bundle` | What CI uses (no installers) |

Artifacts land in `src-tauri\target\release\bundle\nsis\whiteboard_0.1.0_x64-setup.exe` (30.59 MiB)
and `src-tauri\target\release\bundle\msi\whiteboard_0.1.0_x64_en-US.msi` (41.57 MiB).
Install (silent): `whiteboard_0.1.0_x64-setup.exe /S` → installs to
`%LOCALAPPDATA%\whiteboard\whiteboard.exe` (per-user NSIS default) with DLLs under
`resources\` beside it.

### 11.2 Prerequisites (fresh machine)

- Windows 10/11 x64 with **WebView2 runtime** (preinstalled on Windows 11; Evergreen installer needed on Windows 10).
- **Node.js 20** (CI pins 20; no `engines` field in package.json, but lockfile was generated under modern Node).
- **Rust stable** via rustup (`dtolnay/rust-toolchain@stable` in CI) including the MSVC toolchain (Visual Studio Build Tools: MSVC v143 + Windows SDK) for linking.
- PowerShell (for `scripts/fetch-llama.ps1`).
- Internet access once, for: npm crates/packages, `fetch-llama.ps1` (GitHub release), and the user's first-run model download (Hugging Face).

### 11.3 How the sidecar gets in (dev vs production)

1. Run `scripts/fetch-llama.ps1` (defaults: `-Variant vulkan -Tag b13269`): downloads the
   llama.cpp release zip, installs `llama-server.exe` **renamed** to
   `binaries/llama-server-x86_64-pc-windows-msvc.exe` plus all DLLs into
   `src-tauri/binaries/`, and copies the DLLs (not the exe) into `src-tauri/resources/`.
   Both are gitignored; CI does this on every run.
2. **Dev:** `llm_sidecar::find_exe` looks in `CARGO_MANIFEST_DIR/binaries` first
   (then resource-dir strip variants, then exe-dir variants), trying both
   `llama-server.exe` and the triple-suffixed name; child CWD/PATH are pointed at the
   DLL directory because llama.cpp scans its working directory for backend DLLs.
3. **Production:** `tauri.conf.json` declares `externalBin: ["binaries/llama-server"]`
   (Tauri strips the triple → `llama-server.exe` at install root) and
   `resources: ["resources/*"]` (30 DLLs → `resources/` subfolder). The stub exe loads
   `llama-server-impl.dll` via normal DLL search; the spawn code sets child
   CWD/PATH to the resources dir accordingly. Runtime DLL-search paths are all tried
   in order until one contains `ggml.dll` — keep that logic intact if you change layout.

---

## 12. ROADMAP INPUTS

### 12.1 Considered and deferred (with reasons recorded in-repo)

| Idea | Status / reason |
|---|---|
| Voice notes with local transcription (#26) | **Blocked.** No whisper/STT binary or model in repo; WebView2 speech recognition is cloud-based (violates offline principle); bundling whisper.cpp + ggml model (~75–142 MB) exceeded the one-time-download allowance. Earlier attempt to fetch whisper.cpp release assets from this environment got HTTP 403. Unblock: vendor binary+model via fetch script (§10). |
| SQLCipher for DB encryption | **Evaluated 2026-12-15, rejected for this machine:** `bundled-sqlcipher` fails without `OPENSSL_DIR`; `bundled-sqlcipher-vendored-openssl` fails (no full Perl; Git's stripped perl lacks `Locale::Maketext::Simple`). Custom PBKDF2 scheme kept (§3.3). Revisit if a proper build environment appears. |
| Browser-download exports | **Replaced** by native dialogs (multiple-download prompts, no path choice). Done — listed so nobody reintroduces `downloadBlob` paths. |
| Auto-update | **Not configured** (no updater plugin/endpoints). Scaffolded nowhere; adding it needs signing keys + an update feed decision. |
| Embeddings for Ask | Deferred: FTS5 + term-score fallback shipped; embeddings need a second model download + vector plumbing. Architecture makes this an `ask.ts` replacement, not a rewrite (§12.2). |
| Skills framework (#31–39) | **Shipped 2026-12-15** (§7.5): registry/router/orchestrator, 6 builtins (incl. Canvas tasks), custom markdown skills, classification, Continue. Remaining gap: live-model per-skill eval for writing/study/code (Math LIVE-verified with Qwen; Canvas LIVE-verified end-to-end twice — Qwen text-only, then Bonsai 2 27B with screenshots). |
| Model catalog + vision (#40) | **Shipped 2026-12-15** (§2.3): six downloadable GGUF specs (Qwen3-4B text; PrismML Ternary Bonsai 2 27B/9B/4B/2B vision; Qwen2.5-VL-3B vision), Settings download/use/delete with SHA-256 verification, `active_model` switching. This machine runs `bonsai-2-27b` (set in `settings.json` after out-of-band download + hash check; Qwen3-4B file deleted). Resolves the old "pin Qwen forever?" question (§12.3 #6) in favor of a catalog; in-app catalog download still needs one end-to-end Settings-UI run (downloader verified live earlier for Qwen). |
| Studio UI adaptation (#41) | **Shipped 2026-12-15**: app chrome restyled to the uploaded `whiteboard-studio.zip` demo design (`FEATURES.md` #41) — bundled DM Sans/Plus Jakarta Sans/JetBrains Mono, slate/blue token palette (`#F6F7F9`/`#0D0F12`…), lucide icons, 280 px sidebar with filters above the board list, floating canvas toolbar card, 356 px notes panel; new no-restart `set_theme` command backs the header theme-cycle button. Demo-only behaviors (mobile panes, motion, fake canvas) intentionally not ported. Follow-up overlap audit + toolbar-drop fixes shipped same day (`d364230`, `518f917`). |
| Stroke-width options (#42) | **Shipped 2026-12-15**: toolbar select (0.5–8) extends Excalidraw's built-in 1/2/4 — sets `currentItemStrokeWidth`, rewrites selection stroke widths, honored by Sticky/Frame inserts; picker mirrors selection/`currentItemStrokeWidth` via `onChange`. |

### 12.2 Easy vs hard from the current architecture

**Easy (contained, well-factored):**

- New AI actions / prompts / schemas — single pipeline (§10), preview/undo comes free.
- New templates, export formats, sidebar UI — skeletons/helpers + native-dialog pattern exist.
- Retrieval tweaks in Ask — FTS-first/term-fallback seam in `AskPanel`/`ask.ts` is a clean swap point for embeddings later.
- Settings — one struct + clamping + UI modal pattern; sidecar restart on save is automatic.

**Hard (structural):**

- **Sync/multi-device/sharing:** storage is one local SQLite file + in-webview state; there's no account/diff/merge layer at all. This is a new subsystem, not a feature toggle.
- **macOS/Linux:** packaging is Windows-centric (PowerShell fetch, MSVC triple, taskkill/tasklist, NSIS/MSI). The Rust cfg branches for other OSes exist but are untested; sidecar binary acquisition per-OS is unbuilt.
- **Real-time collaboration:** Excalidraw canvas state is serialized wholesale (elements+files JSON) on every save; no operation log exists to sync.
- **Finer-grained encryption:** whole-file scheme means every persist re-encrypts the entire DB and there's a ≤30 s loss window; per-page/per-board encryption would require replacing the serialize-based design (e.g. SQLCipher).
- **Global hotkey quick-capture:** current capture is in-app only; OS-level capture needs a global-shortcut plugin + permission story.

### 12.3 Questions for the owner before the next round

1. **License:** what license should the project carry (and process for the JSZip MIT/GPL dual-license choice)?
2. **Voice (#26):** is a second one-time download (~75–142 MB whisper model) acceptable now, or does the single-download rule still bind?
3. **Encryption:** require passphrase re-entry to disable encryption (closes the §3.3 gap), or keep the documented convenience?
4. **Distribution:** code-signing certificate available? Want the Tauri updater wired (needs signing keys + feed hosting), or stay manual-install?
5. **Platforms:** stay Windows-only, or is macOS/Linux support a goal (it changes packaging work significantly)?
6. **Model policy:** RESOLVED 2026-12-15 — catalog shipped (#40): user-switchable downloadable models in Settings (§2.3, §12.1). Open follow-up: bundle/signing treatment for third-party GGUFs if redistributing.
7. **Data folder:** keep the custom-data-dir feature (fresh DB per folder is a footgun), or simplify to always-default?
8. **Ask quality:** invest in embeddings for Ask, or accept keyword retrieval limits?

---

*Document generated from code/config/test evidence gathered 2026-12-15. When in doubt during future work, trust the code + `FEATURES.md` over this prose.*

## Confidence notes

Parts of this document I am least sure about, in order:

1. **§2.3 model license** — not recorded anywhere in the repo; I deliberately did not assert upstream terms. Verify from the Hugging Face model card before any redistribution.
2. **§2.3 which GPU backend actually runs** — the DLL set includes Vulkan + many CPU variants, and `-ngl 99` is default, but which device llama-server picked on the reference machine (RTX 3060 vs Intel UHD 770 vs CPU fallback) was never logged. Tok/s figures (§7.4/§8.3) are real metrics readings, but their hardware path is unrecorded.
3. **§8.3 some numbers' provenance** — document load (568 ms), heap (~26 MB), shell working set (~39 MB), and ~6 s cold model load come from the audit record/`FEATURES.md` rather than a fresh measurement during this brief's research; tok/s and element-benchmark figures were re-observed live. Time-to-boards-loaded is recorded in-app but its value was not captured into docs.
4. **§6 verification levels** — "Live" means exercised via CDP automation against the installed build on 2026-12-15 (per `FEATURES.md` evidence), not by a repeatable in-repo E2E suite (none exists). A few rows (e.g. #23 streaming stop, #29 trap cycling) rest on that session's notes rather than re-runs during this research.
5. **§3.3 token exposure nuance** — the sidecar token is readable by any script running in the webview (by design, the frontend needs it). I stated the same-user-process threat as out of scope; that's an assessment, not something the code documents.
6. **§9 non-Windows paths** — the cfg branches exist, but I did not compile or run them; "untested" is the accurate label, and there may be additional latent Windows-only assumptions (paths, `taskkill`, PowerShell fetch) beyond the ones listed.
7. **§12.2/12.3** — the easy/hard assessments and owner questions are engineering judgment derived from the architecture, not facts from the code; treat them as proposals.
8. **ZIP-side license choice (§2.1)** — JSZip is `(MIT OR GPL-3.0-or-later)`; the repo contains no statement of which side was chosen, so "MIT by implication" is my inference from the absence of GPL artifacts, not a documented decision.
