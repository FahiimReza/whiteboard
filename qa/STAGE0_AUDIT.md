# Stage 0 audit — triage and baseline (2026-12-16)

Plan: `.kilo/plans/1797367000011-ai-copilot-v2-staged-plan.md` Stage 0.
Method: probed the installed model directly by launching the bundled
`llama-server` on port 18080 with the app's own spawn settings
(ngl 99, ctx 8192, `--jinja --metrics`, mmproj attached) and replaying the
exact router/canvas prompts the app sends. No app build was running at audit
time; app-level CDP re-verification of the fix ran later the same session
against a rebuilt release (see "Live verification" below).

## Bug discrimination (ranked hypotheses → verdicts)

Request: "Create a flowchart for learning machine learning", empty board.

1. **Router mode rejection — CONFIRMED root cause (live probe).**
   Exact router prompt + strict schema (temp 0.1) returned:
   `{ "skills": ["canvas"], "reason": "…", "mode": "do it for me" }`.
   `mode` echoes the prompt's human label list; `RouteSchema`'s enum
   `["do","hint","check","explain","practice","outline"]` rejected the whole
   route → silent keyword fallback. On a board whose note/canvas text scores
   higher for another skill, that fallback misroutes (fallback scoring also
   ignored `requiresContent` and matched keywords against note+canvas text).
2. **Draw-intent misroute to writing — CONFIRMED as the note-dirtying path.**
   If routing lands on the writing skill, its raw model output becomes
   `change.note` (writing.ts) verbatim — JSON-shaped replies appear in the
   note drawer. No guard existed.
3. **Empty `{}` schemas in App skill calls — real, but NOT the discriminant.**
   Replaying the canvas prompt with `schema: {}` temp 0.4 returned valid ops
   JSON (7 items/6 edges); the model fishes fine. Still fixed: unconstrained
   grammar makes output shape luck. Canvas now uses a strict
   `CanvasOpsJsonSchema`; free-text skills use the `{text}` Rewrite envelope.
4. **`<think>` leakage — latent, not observed on this server build.**
   `/props`: `reasoning_format: "none"`, `reasoning_in_content: false`;
   reasoning arrived in the separate `reasoning_content` field and `content`
   was clean JSON in all probes. Stripping added anyway (`jsonText.ts`) so a
   server/format change cannot leak reasoning into parsers or the note.
5. **Sampling mismatch — contributing.** Server defaults observed:
   temp 1.0, top_k 20, top_p 0.95, **min_p 0.05** (Bonsai card wants 0).
   Per-request sampler params now pass through `llmComplete` opts; per-model
   presets land in Stage 1. Also observed: a 200-token cap on a chat prompt
   returned **empty content** (reasoning ate the budget) — thinking models
   need generous caps, noted for Stage 2.

## Fixes applied (owning layers)

- `src/lib/aiClient.ts` — `stripReasoning` on complete + streamed content;
  sampler opt passthrough (`top_p/top_k/min_p/presence_penalty/max_tokens`);
  new `llmCompleteText` (Rewrite envelope, unwrapped).
- `src/lib/jsonText.ts` (new) — pure `stripReasoning`, `extractJsonObject`,
  `unwrapTextEnvelope`, `looksLikeCanvasOpsJson`.
- `src/lib/agent/router.ts` — mode enum in server schema + short mode ids in
  prompt; `normalizeMode` alias map ("do it for me" → `do`, …) instead of
  whole-route rejection; JSON extracted before parse; `hasDrawIntent` forces
  canvas first for draw requests; fallback respects `requiresContent`.
- `src/lib/agent/types.ts` — optional `llmStructured(prompt, schema, image?)`
  on `SkillRunInput`.
- `src/lib/agent/skills/canvas.ts` — exported strict `CanvasOpsJsonSchema`;
  prefers `llmStructured`; `parseOps` via `extractJsonObject`.
- `src/lib/agent/skills/writing.ts` — structured envelope when available;
  refuses canvas-ops JSON as a note change (explicit message, no change).
- `src/App.tsx` — no more `{}` schemas: skill `llm` → `llmCompleteText`,
  `llmStructured` → `llmComplete(prompt, schema, …)`, image path →
  `llmCompleteText(..., image)`; draw-intent guard after Auto routing;
  Continue uses `llmCompleteText`.

## Regression tests (13 new; suite 194 → 207)

- `src/lib/__tests__/jsonText.test.ts` — think stripping (closed/unclosed),
  JSON extraction, envelope unwrap, canvas-ops detection.
- `src/lib/agent/__tests__/stage0.test.ts` — Auto flowchart request: router
  accepts `"do it for me"` mode, draw-intent overrides a writing route,
  think-wrapped canvas JSON builds elements, `change.note` undefined;
  writing skill refuses canvas-ops JSON.
- `router.test.ts` — mode-alias normalization, draw-intent override,
  think-wrapped router JSON, unit tests for both helpers.

## Installed model / engine facts (fresh evidence)

- `%APPDATA%\com.diego.whiteboard\models\` (only files present):
  - `Ternary-Bonsai-2-27B-Q2_0.gguf` — 7,626,008,928 bytes,
    SHA-256 `4f99aed01b8a877e153f9aa6569a4440fe17c59701cc0953e36d7f460549e70e`
    = catalog `bonsai-2-27b` hash-exact (v2 repo `prism-ml/Ternary-Bonsai-2-27B-gguf`).
    GGUF header: magic `GGUF`, version 3, 851 tensors, 49 metadata KVs.
  - `Ternary-Bonsai-2-27B-mmproj-Q8_0.gguf` — 629,246,976 bytes (catalog-exact size).
- `settings.json`: `active_model: "bonsai-2-27b"`, ngl 99, ctx 8192, threads 0.
- llama-server `--version`: repo `src-tauri\binaries\` **b13269**
  (commit 467be7e23); installed `%LOCALAPPDATA%\whiteboard\resources\`
  launcher **b13269** (same commit) — both ≥ b11556, so stock Q2_0 support is
  present and **no engine upgrade is needed (G3 not triggered)**.
- `/props`: `build_info=b13269-467be7e23`, `model_ftype=Q2_0`,
  modalities vision+video, chat template present.
- Backends present in `binaries/`: `ggml-vulkan.dll` + full CPU variant set.

## Coherence check (live, temp 0.7, max_tokens 200)

1. "Capital of France?" → `"The capital of France is Paris."` — sensible.
2. "17 + 25?" → `"42"` — sensible.
3. "Haiku about autumn leaves" → `""` (empty) — reasoning consumed the
   200-token budget before any content (truncation class, see hypothesis 5).

Verdict: model is coherent on this engine build; earlier garbage-class
failures are explained by routing/grammar, not corrupt weights.

## Hardware (this machine)

- CPU: 20 logical processors (i5-13600K class per PROJECT_BRIEF §8.3).
- RAM: 15.8 GB total (Win32_ComputerSystem); ~0.8 GB free while the probe
  server held the model.
- GPU: NVIDIA GeForce RTX 3060 (Win32 reports AdapterRAM 4 GB — known 32-bit
  cap; card is the 12 GB SKU per §8.3) + Intel UHD 770 iGPU.

## Skills-prompt status table (refreshed; plan §0, unchanged verdicts)

| Area | Status | Note |
|---|---|---|
| Chat agent | PARTIAL | unchanged; Stage 2 |
| Skill framework | DONE | unchanged; router hardened this stage |
| Math engine | PARTIAL | unchanged; Stage 5 |
| Verifiers | DONE | unchanged |
| Model switching | PARTIAL | unchanged; Stage 1 |
| Vision | PARTIAL | unchanged; Stage 3 |
| Handwriting | MISSING | Stage 3 |
| Drawing | PARTIAL | routing bug fixed here; layout quality Stage 4 |
| Data layer | DONE | unchanged (schema v4) |
| Sidecar | DONE | unchanged |
| Hardware defaults | MISSING | Stage 1 |

## Live verification of the fix (sidecar level, same session)

Replaying the fixed prompts against the running server:

- Router (enum schema + short mode ids): `{"skills":["canvas"],…,"mode":"do"}`
  — valid, no fallback (6.6 s).
- Canvas (strict `CanvasOpsJsonSchema`, temp 0.4): valid ops — layout
  `flowchart`, 8 items, 8 edges (33.6 s) — parses through the app's Zod shape.

App-level CDP verification (rebuilt release, installed via NSIS `/S`,
driven with `qa/drivers/cdp.mjs`): on a fresh empty test board, Skills →
Auto → "Create a flowchart for learning machine learning" produced preview
"Canvas tasks — UNVERIFIED, Canvas elements: 0 → 36"; after Accept the DB
held 36 elements (frame "Learning Machine Learning", 11 bound arrows,
12 text labels incl. "Learn math: Linear algebra, calculus, probability")
and the note remained **empty** (length 0). Test board deleted via IPC
afterwards; user's existing boards untouched. Unit/integration regression
suite: `npm test` 207/207 (25 files), `npm run lint` PASS, `npm run build`
PASS, `cargo test` 37/37, `cargo clippy --all-targets -- -D warnings` PASS.

## Gate G1 (report only — nothing deleted, nothing downloaded)

Current install: **Bonsai 2 (v2) 27B Q2_0 + mmproj Q8_0**, hash-exact vs the
in-code catalog, coherent on bundled b13269. Target per plan: **Bonsai 2.5
27B Q2_0 + mmproj-Q8_0** from `prism-ml/Ternary-Bonsai-2.5-27B-GGUF`
(Apache-2.0). No engine upgrade needed (b13269 ≥ b11556). Awaiting user
confirmation before any download (G2) or deletion of the v2 files (G1).
