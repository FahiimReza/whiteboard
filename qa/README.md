# qa/ — live QA driver for the installed app

Ad-hoc CDP (Chrome DevTools Protocol) harness used to verify the installed
Tauri build end-to-end (UI + IPC + sidecar + files on disk). Results of a run
live in `TEST_REPORT.md` (this file's sibling) — re-verify before trusting it.

## Launch the app under test

The **installed** build (not `tauri dev`), with WebView2 remote debugging:

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222'
Start-Process "$env:LOCALAPPDATA\whiteboard\whiteboard.exe"
```

(Install first: `src-tauri\target\release\bundle\nsis\whiteboard_0.1.0_x64-setup.exe /S`.)

## Driver: `drivers/cdp.mjs`

Talks to `http://127.0.0.1:9222`. Modes:

| Mode | Usage | Notes |
|---|---|---|
| `dom` | `node qa/drivers/cdp.mjs dom` | Prints `{text (first 4000 chars), buttons[]}` of the page |
| `click` | `node qa/drivers/cdp.mjs click <substring>` | Clicks the first button whose text contains the substring (**synthetic** click — bypasses modal blocking) |
| `evalfile` | `node qa/drivers/cdp.mjs evalfile <path.js>` | Runs an async JS snippet in page context; `window.__TAURI_INTERNALS__.invoke` reaches all Tauri commands. Snippets in `drivers/` (seed/state helpers from earlier rounds) and `evals/` (this run) |
| `waittext` | `node qa/drivers/cdp.mjs waittext <substr> <seconds>` | Polls body text until substring appears |
| `key` | `node qa/drivers/cdp.mjs key <Tab\|shiftTab\|Escape\|ctrl+k\|ctrl+shift+n\|...>` | **Trusted** CDP key events (`Input.dispatchKeyEvent`) — use for shortcuts/focus tests |
| `setfile` | `node qa/drivers/cdp.mjs setfile <abs-path>` | Sets the Import `<input type=file>` via `DOM.setFileInputFiles` |
| `focusinfo` | `node qa/drivers/cdp.mjs focusinfo` | Reports `document.activeElement` info |

## Native-dialog helper: `drivers/accept-all-dialogs.ps1`

Export flows open real Win32 `#32770` "Save As" dialogs that UIA root
enumeration misses (they are owned windows). This script enumerates them via
Win32 `EnumWindows`, foregrounds each, and clicks its real Save button
(bounding-rect center). Usage after triggering an export:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File qa/drivers/accept-all-dialogs.ps1
```

Export **one format at a time and accept its dialog before triggering the
next** — synthetic CDP clicks bypass modal blocking and stack dialogs
(each still works, but sequencing gets confusing).

`drivers/enumwin.ps1` lists visible top-level windows (debugging aid);
`drivers/accept-save-dialog.ps1` is the earlier root-scan variant (kept for
reference; prefer `accept-all-dialogs.ps1`).

## Conventions for eval snippets

- Return a JSON-serializable value; the driver prints it.
- To verify persisted state, re-read via IPC (`get_note`, `get_canvas`,
  `list_boards`, …) — DOM text alone doesn't prove the DB changed.
- Clean up test boards/files created during a run, and leave the app data
  dir as found (encryption off unless the test says otherwise).

## Known harness limits

- No screenshot assertions (headless text/DOM only).
- Canvas drawing gestures are not simulated; canvas content is seeded via
  `save_canvas` IPC with Excalidraw-shaped elements instead.
- `click` is synthetic: it can click through modals. Use `key` (trusted)
  when testing modality, focus traps, Esc layering, or shortcuts.
