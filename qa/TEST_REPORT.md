# Step 7 live test report — installed build (2026-12-15)

Method: installed NSIS build (`%LOCALAPPDATA%\whiteboard\whiteboard.exe`), launched
with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`, driven over
CDP (`qa/drivers/cdp.mjs`) plus DB/file inspection (`qa/drivers/dbcheck.py`,
`boardslist.py`). Real user DB at `%APPDATA%\com.diego.whiteboard\whiteboard.db`.
Failures found were **recorded, not fixed**, per step-7 instructions.

Verdicts: **PASS** = exercised live this run · **PARTIAL** = exercised in part ·
**FAIL** = broken live · **NOT TESTABLE** = harness cannot reach it this run ·
**BLOCKED** = known pre-existing block.

## Per-feature results (FEATURES.md numbering)

| # | Feature | Verdict | Evidence this run |
|---|---|---|---|
| 1 | Infinite canvas | PARTIAL | Programmatic inserts work (sticky/AI). Mouse pan/zoom/draw tools not driven by CDP click harness. |
| 2 | Stickies/shapes/text/arrows | PASS | `+ Sticky` on QA Main: DB canvasCount 5→7 (added `rectangle`,`text`). AI Cluster added labelled group elements 7→11. |
| 3 | Frames | **FAIL** | `+ Frame` → toast `Cannot read properties of undefined (reading 'forEach')`; canvasCount unchanged (7). |
| 4 | Image embeds | PARTIAL | Seeded image element persisted across reload (`hasImageFile: true`, type `image` in DB, samples intact). Native file-picker insert not driven this run. |
| 5 | Templates | **FAIL** | Template → Brainstorm created board "Brainstorm template" but canvasCount 0 (`frames:0, arrows:0` repeatedly). Same root cause as #3. |
| 6 | Presentation | PASS | Overlay `Board — 1 / 1`, Prev/Next, focus inside dialog (`focusinfo`: BUTTON "✕ Esc", inDialog), Esc exits. |
| 7 | Export PNG/SVG/PDF | PARTIAL | Not re-run this run (native-dialog verified in follow-up round on pre-Phase-0 build; export code unchanged). JSON export PASS — see #17. |
| 8 | Undo/redo | PASS | AI Accept 7→11 elements, Undo button → back to 7 (DB-verified). Redo button not clicked this run. |
| 9 | Shortcuts + help | PASS | Ctrl+K palette, Ctrl+Shift+N capture, `⌨ ?` help dialog listing all chords, Esc layering. Ctrl+S / Ctrl+P chords not pressed this run. |
| 10 | Theme | PASS | Settings select Light→Save removed `.dark` class; System→Save restored dark (OS dark). Sidecar restart on Save reached `AI: ready`. |
| 11 | Markdown editor/preview | **FAIL (checkboxes)** | Edit/append persisted (note 267→292 chars, DB-verified); Preview renders. But preview task checkboxes are `disabled` — see Failures. |
| 12 | Backlinks/wikilinks | PASS | LINKS OUT `[[Board 1]]`, missing `[[Missing QA Link]] ?`; clicking navigated to Board 1; Board 1 shows `← QA Main` backlink. |
| 13 | Tags | PASS | Panel Add `qatest, release` → DB tags `["qatest","release"]`, sidebar chips. Observation: `#hashtags` in note text did not auto-populate the panel (explicit tags only). |
| 14 | FTS search | PASS | Search `zebra` → hit with snippet. DB check: FTS matches `zebra` and UI-appended `zebra2` (trigger path proven live). |
| 15 | History | PARTIAL | Modal lists 3 auto snapshots with Restore buttons (canvasKB/noteChars). Restore click not re-run this run (follow-up PASS with confirm). |
| 16 | Trash | PASS | Full cycle on imported board: ✕ → ConfirmDialog → `deleted_at` set; Trash modal Restore → `deleted_at` cleared, note intact. Permanent delete exercised ×4 during cleanup. |
| 17 | Export/import MD+JSON/ZIP | PASS | JSON export via native Save As → `whiteboard-backup-2026-12-15.json` (421,466 B, keys `app/version/exported_at/boards`; test file deleted after). MD import via `setfile` → board 25 "Import QA Note" + toast. ZIP not re-run. |
| 18 | DB encryption | PASS | Full relaunch cycle: Enable passphrase → only `whiteboard.db.enc` on disk; clean quit (no orphans); relaunch → lock screen; wrong passphrase → `wrong passphrase or corrupted encrypted database`; correct → boards load, `.enc.bak` rotated; Disable (confirm) → plaintext `.db` restored, `.enc`/`.bak` removed, settings.json back to 131 B. |
| 19 | Sidecar lifecycle | PASS | Killed `llama-server` pid 30096 → StatusPill `AI: loading…` → `AI: ready`; new pid 9452 started 11:14:16. Clean-quit-no-orphan re-verified during #18. GPU→CPU startup fallback NOT TESTABLE (GPU healthy on this machine). |
| 20 | AI actions | PARTIAL | Cluster full loop live: preview `Canvas elements: 7 → 11`, Accept DB-verified. Summarize/Flowchart/Rewrite not re-run (follow-up PASS). |
| 21 | AI preview+accept | PASS | Preview modal wording `Nothing has changed yet — accepting applies it as one undoable step`; Accept applied; Undo reverted. Reject/Esc path not re-run. |
| 22 | Ask notes | PASS | Answer streamed `The login service had error…`, Sources `[1] QA Main [2] Board 1`. Gibberish query → `No notes matched your question.` (negative path OK). |
| 23 | Streaming/stop | PASS w/ observation | Streaming observed. Answer self-ended with `Stopped — showing the partial answer above.` after ~2 tokens without Stop being pressed — possible premature stop condition; partial-answer handling itself behaved correctly. |
| 24 | Status/errors | PASS w/ minor | Inline status during restart PASS. Minor: after restoring a valid model, sidebar still showed the stale corrupt-model banner (`Re-download model`) until reload, while Settings already said `integrity verified`. Restart-click on a corrupt model showed generic `not downloaded yet` wording; corrupt wording appeared after reload. |
| 25 | Quick capture | PASS | Ctrl+Shift+N → dialog; keyboard-only fill + Ctrl+Enter created board 26 `QuickCap QA` with marker note and switched to it. |
| 26 | Voice notes | BLOCKED | Unchanged: no local whisper binary/model; WebView2 SpeechRecognition is cloud. |
| 27 | Settings | PASS | Theme round-trip via Save; model line live: `downloaded (integrity verified)`; ngl/threads/ctx/data-folder fields present (values not changed this run; data-dir change not exercised). |
| 28 | Onboarding | PASS | Cleared `wb_onboarded` + hid model + reload → `Welcome 👋` dialog with download/skip copy; Skip dismissed. Minor: no replay button in Settings. |
| 29 | Accessibility | PARTIAL PASS | Focus-inside-dialog, Esc one-layer-only (Credits over Settings), keyboard-only Quick Capture observed live. Full Tab-cycle protocol not repeated (follow-up PASS). |
| 30 | Performance | PASS | PerfModal: boards loaded 192 ms, document load 115 ms, JS heap 8.8–10.0 MB, benchmark 0.28 ms/pass over 1000 elements. |

## Phase 0 step verification (live)

- **Step 2 migrations — PASS (real DB):** `PRAGMA user_version = 1`; all 5 `trg_fts_*` triggers present; `deleted_at` column present; FTS finds `zebra2` appended through the UI after migration (notes trigger path live).
- **Step 4 sidecar — PASS crash-restart** (pid 30096 → 9452, `AI: loading…` → `AI: ready` within ~12 s). GPU→CPU startup fallback: NOT TESTABLE here (GPU path healthy).
- **Step 5 SHA-256 verify — PASS:** model removed → sidebar `Local AI model … not downloaded yet / Download model`; same-size corrupt (zero) model planted → Restart refused spawn (old sidecar kept), reload → `The downloaded model failed its SHA-256 integrity check… Re-download model`; genuine model restored (exact 2,497,280,736 B) → Restart → `AI: ready`.
- **Step 6 licensing — PASS:** Credits & licenses modal opens over Settings, shows generated table incl. `llama.cpp (llama-server) … MIT`, Esc closes only the top layer.
- **Steps 1/3** (clippy/deps, settings defaults): covered by final suites + unit tests this run (see commit), not live UI paths.

## Failures by severity (not fixed, per instructions)

1. **SEV-2 — Templates and Frame insert broken (#5, #3).** `+ Frame` throws
   `Cannot read properties of undefined (reading 'forEach')` (toast, no element added);
   every template board is created empty (0 elements). Suspected common root cause in
   skeleton conversion for frame elements (`insertSkeletons` in `src/App.tsx` →
   `convertToExcalidrawElements`, `frameSkeleton` in `src/lib/canvasElements.ts`).
2. **SEV-3 — Preview checklist checkboxes inert (#11).** Rendered `<input disabled="">`
   (plus stray `node="[object Object]"` attribute): clicks no-op, `focus()` fails, DB
   unchanged after multiple attempts (synthetic and trusted-space). Cause: `NotePreview`
   spreads remark-gfm props (incl. `disabled`) and overrides only `checked`/`onChange`.
   `toggleCheckbox` logic itself is unit-tested; the live write-back path is unreachable.
3. **SEV-4 minors:** stale corrupt-model sidebar banner after model restore (until
   reload); Restart-on-corrupt shows generic missing wording until reload; Ask answer
   self-stops early (`Stopped — partial`); inline `#hashtags` don't populate tag panel;
   no onboarding replay affordance.

## Harness artifacts (not app bugs)

- `cdp.mjs type` double-inserts characters (keyDown text + char event) — use `insert`.
- UIA `Invoke` on the Save button failed; coordinate-click helper
  (`accept-all-dialogs.ps1`) worked against the same dialog.
- `click "Ask"` substring-matches the sidebar button before the dialog submit — use
  dialog-scoped clicks (now in `qa/evals/`).

## Cleanup

QA boards 23/24/25/26 permanently deleted through the UI; `boardslist.py` shows only
`Board 1`. Test export JSON removed from Downloads. Encryption left off, theme left on
System, genuine model in place, onboarding flag set — i.e. environment as found.
App quit gracefully at the end of the run (see suites step).
