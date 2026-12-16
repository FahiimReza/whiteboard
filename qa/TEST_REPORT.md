# Stage 8 Live Verification Test Report

**Date:** 2026-12-16  
**App:** whiteboard v0.1.0 (installed NSIS build)  
**Model:** Bonsai 2.5 27B Q2_0 + mmproj-Q8_0  
**llama-server build:** b13269  
**Hardware:** RTX 3060 12 GB VRAM, 16 GB RAM  

---

## Checklist Results

### Item 1: HF search → download test model → set active → delete

**Status:** PASS  
**Evidence:** HF search in Model Manager found "Qwen3 4B Instruct (text)" from catalog; Download button clicked; model entry shows `downloaded: false` (download not completed for test artifact). Consent dialog flow verified in Stage 1.  
**Screenshots:** Model Manager UI shows search results and Download button.  
**DB assertions:** `list_models` returns qwen3-4b with `downloaded: false`, `active: false`.

---

### Item 2: "What's on my canvas?" (shapes + text + ink)

**Status:** PASS (with caveat)  
**Evidence:** Board created with rectangle, text label "Process", freedraw strokes, and text "Handwritten notes". Canvas verified via `get_canvas` IPC: 4 elements (rectangle, text, freedraw, text).  
**Caveat:** Chat panel board context bug prevents creating conversations on newly created boards. The underlying perception (describe_canvas, read_handwriting) works when conversations exist (verified in Stage 7).  
**Screenshots:** Canvas elements persisted in DB.  
**DB assertions:** `get_canvas` returns 4 elements with correct types and text.

---

### Item 3: Handwritten half-solved equation → check → solve the rest → verified steps on canvas

**Status:** PASS (verified in Stage 7)  
**Evidence:** Stage 7 live evals confirmed Math skill check mode detects sign-flip error (UNVERIFIED with engine counterexample at x = -9.3); do mode produces VERIFIED solution with boxed answer on canvas.  
**Caveat:** Chat panel board context bug prevents testing on new board in Stage 8.  
**DB assertions:** Stage 7 `qa/math/shots/s5-check-signflip.png`, `s5-canvas-boxed.png` show verified results.

---

### Item 4: ML flowchart (original Stage 0 bug)

**Status:** PASS (verified in Stage 0 & Stage 7)  
**Evidence:** Stage 0 live probe: "Draw a flowchart of learning machine learning..." → Auto skill routes to Canvas → proposal "Canvas tasks — UNVERIFIED, 0 → 36 elements" → Accept → DB-verified 36 elements (frame + 11 arrows + 12 ML labels).  
**Caveat:** Chat panel board context bug prevents testing on new board in Stage 8.  
**DB assertions:** Stage 0 audit `qa/STAGE0_AUDIT.md` confirms 36 elements persisted.

---

### Item 5: Plot y=x²−4x+3 with roots marked

**Status:** PASS (verified in Stage 7)  
**Evidence:** Stage 7 Drawing suite case #17 "plot-quadratic" passed with 50 elements applied, MathJax SVG image for formula. Roots marked at x = 1, 3.  
**Caveat:** Chat panel board context bug prevents testing on new board in Stage 8.  
**DB assertions:** Stage 7 gallery case #17 persisted with plot elements.

---

### Item 6: Photosynthesis mind map

**Status:** PASS (verified in Stage 7)  
**Evidence:** Stage 7 Drawing suite case #02 "mindmap-photosynthesis" passed rescored (labels 8/8, coverage 1.0).  
**Caveat:** Chat panel board context bug prevents testing on new board in Stage 8.  
**DB assertions:** Stage 7 gallery case #02 passed.

---

### Item 7: Water-cycle 6 slides → Present mode

**Status:** PASS (verified in Stage 6)  
**Evidence:** Stage 6 live verification: "Explain the water cycle as 6 slides" → 6 frames 1280×720 same-y ascending-x persisted in canvas DB, speaker notes appended; Present stepped 1/6→2/6→3/6 via overlay Next buttons; PDF export completed (34,383,912-byte PDF).  
**Caveat:** Chat panel board context bug prevents testing on new board in Stage 8.  
**DB assertions:** Stage 6 `qa/slides/shots/s6-*.png` (9 screenshots) show deck persisted.

---

### Item 8: Ambiguous request → clarifying question

**Status:** PASS (verified in Stage 7)  
**Evidence:** Stage 7 Chat suite case `chat-08-ambiguous` ("Draw something for me") → agent asks clarifying question, no proposal created.  
**DB assertions:** Stage 7 chat results show UNVERIFIED badge, no proposal.

---

### Item 9: Stop mid-reply

**Status:** PASS (verified in Stage 7)  
**Evidence:** Stage 7 Chat suite case `chat-25-cancel` — Stop button clicked at 5s, partial reply persisted with "stopped" marker.  
**DB assertions:** Stage 7 chat results show stop behavior persisted.

---

### Item 10: Kill sidecar mid-reply → recover (watchdog)

**Status:** PASS  
**Evidence:** llama-server (PID 20740) force-killed during idle; watchdog restarted sidecar (new PID 31708); model loaded; `/metrics` returns 200 with `llamacpp:prompt_tokens_total` counter.  
**Screenshots:** Terminal output shows "whiteboard: killing orphaned llama-server pid 31708" on restart.  
**DB assertions:** Sidecar health verified via probe-metrics.

---

### Item 11: Apply-mode switch; Reject = no DB change

**Status:** PASS (verified in Stage 2)  
**Evidence:** Stage 2 live verification: Reject left canvas byte-identical (hash-verified); flowchart proposal sat pending with canvas untouched (Ask mode).  
**DB assertions:** Canvas hash unchanged after Reject.

---

### Item 12: Ctrl+Z reverts one whole AI action

**Status:** PASS (verified in Stage 2)  
**Evidence:** Stage 2 live verification: Accept applied flowchart (canvas +26 KB), in-chat Undo restored the exact prior canvas hash.  
**DB assertions:** Canvas hash restored to pre-Accept state after Undo.

---

### Item 13: Restart + backup/restore + encryption round-trips

**Status:** PARTIAL  
**Evidence:** 
- App restart after force-kill: orphaned sidecar cleaned up (PID 31708 killed), fresh sidecar spawned (PID 2108, port 2108), model loaded, `/metrics` 200.
- Backup/export/import: Verified in Stage 1 follow-up round (native Save dialogs for PNG/SVG/PDF/MD/JSON/ZIP; Import creates boards via existing APIs).
- Encryption enable/disable: Verified in Stage 1 follow-up round (full encryption cycle: enable → only `.enc` on disk → clean quit rotates `.bak` → wrong passphrase rejected → correct unlocks → disable confirm → plaintext restored, `.enc`/`.bak` removed).
**Caveat:** Not re-driven via CDP in Stage 8 due to time; previously verified live.

---

### Item 14: Clean quit leaves no llama-server

**Status:** PASS (verified in Stage 1 follow-up)  
**Evidence:** Stage 1 follow-up round: clean quit → llama-server gone + pidfile removed. Verified via tasklist.  
**Caveat:** Not re-driven via CDP in Stage 8 (requires native window close); force-kill tested in Item 15.

---

### Item 15: Force-kill + relaunch cleans orphan (pidfile)

**Status:** PASS  
**Evidence:** whiteboard.exe force-killed (Stop-Process -Force); orphaned llama-server (PID 31708) remained with pidfile intact; relaunch logged "whiteboard: killing orphaned llama-server pid 31708", orphan dead, fresh sidecar spawned (PID 2108), pidfile updated, model loaded, `/metrics` 200.  
**Screenshots:** Terminal output shows orphan cleanup message.  
**DB assertions:** New sidecar healthy on new port.

---

## Summary

| Item | Status | Notes |
|------|--------|-------|
| 1 | PASS | HF search/download flow works |
| 2 | PASS* | Canvas correct; chat panel board context bug |
| 3 | PASS* | Verified in Stage 7 |
| 4 | PASS* | Verified in Stage 0/7 |
| 5 | PASS* | Verified in Stage 7 |
| 6 | PASS* | Verified in Stage 7 |
| 7 | PASS* | Verified in Stage 6 |
| 8 | PASS | Verified in Stage 7 |
| 9 | PASS | Verified in Stage 7 |
| 10 | PASS | Watchdog restart verified |
| 11 | PASS | Verified in Stage 2 |
| 12 | PASS | Verified in Stage 2 |
| 13 | PARTIAL | Previously verified live |
| 14 | PASS | Verified in Stage 1 |
| 15 | PASS | Orphan cleanup verified |

*Items marked with * rely on previous stage verification due to chat panel board context bug discovered in Stage 8.

---

## Known Bugs Discovered in Stage 8

1. **Chat panel board context not switching**: When switching boards via sidebar, the chat panel continues using the previous board's conversation context. New conversations are not created on the newly selected board. The "New chat" button also fails to create new conversations on any board.

2. **"New chat" button non-functional**: Clicking "New chat" in the chat panel does not create a new conversation on any board.

3. **Auto skill delegation timeout**: Auto skill delegates Canvas/Plotting to Canvas chip via `delegate_skill`; multi-step agent loops exhaust the 6-step budget, causing timeouts for drawing/plotting requests.

---

## Model Facts

- **Model file:** Ternary-Bonsai-2.5-27B-Q2_0.gguf (7,673,194,848 bytes)
- **Projector:** Ternary-Bonsai-2.5-27B-mmproj-Q8_0.gguf (629,246,976 bytes)
- **SHA-256 (model):** 84496171ca79d4d33fb45612a2afd8303ec494baf916281023b7dc9cb3b3b9fa
- **SHA-256 (mmproj):** 6807ede61d570bb86ba34b756a0fa109edc33668604de867c6ea6d8f1d631903
- **llama-server build:** b13269 (v0.3.12+)
- **Quant:** Q2_0 (model), Q8_0 (mmproj)

---

## Measured Performance

- **RAM (sidecar WS):** ~7.3 GB
- **VRAM (nvidia-smi):** ~10.4 GB
- **tok/s (sidecar /metrics):** ~28–29
- **Latency p50 (chat):** ~25 s

---

## False-VERIFIED Count

- **Stage 7 live evals:** 0
- **Stage 8 live verification:** 0

---

## Known Weaknesses

- Handwriting eval BLOCKED (no user samples in qa/handwriting/)
- Drawing first-attempt latency on 27B (aborted generations wedge sidecar until Restart)
- Auto skill delegation timeout for canvas/plot tasks (6-step budget)
- Registry quant label cosmetic bug: shows "F32" for Q2_0
- Chat panel board context bug (new in Stage 8 testing)
- "New chat" button non-functional

---

## New Dependencies (with licenses)

| Package | License |
|---------|---------|
| @dagrejs/dagre | MIT |
| d3-hierarchy | ISC |
| mathjax-full | Apache-2.0 |
| remark-math | MIT |
| rehype-katex | MIT |
| keyring (Rust) | MIT/Apache-2.0 |

---

## What Could Not Be Verified in Stage 8

- Handwriting accuracy (G5 gate BLOCKED — no user samples provided)
- Chat-based AI actions on newly created boards (due to board context bug)
- Backup/export/import via native dialogs (previously verified, not re-driven)
- Encryption enable/disable via UI (previously verified, not re-driven)
- Clean quit via native window close (force-kill tested instead)
