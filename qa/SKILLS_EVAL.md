# Skills eval — results (Stage 5; Stage 6 adds slides/research)

Date: 2026-12-15 (Canvas cases added same day; slides/research 2026-12-16). Cases: `qa/skills_eval.json` (80 cases, 10 per built-in skill).
Runner: `src/lib/agent/__tests__/skillsEval.test.ts` — runs the real skill
`run` + `verifier` pipeline with a **FakeLLM** (canned or sequenced responses)
and a **FakeSandbox** (canned results). No live model, no network, no Worker.
Re-run: `npm test -- src/lib/agent/__tests__/skillsEval.test.ts`.

**This measures pipeline/badge logic, not live-model quality.** A live Qwen3
eval (real prompts through the sidecar, judged against the same expectations)
has NOT been run — it needs the installed app / a running sidecar.

## Result (after fixes below): 80/80 cases pass

| Skill | Cases | VERIFIED | UNVERIFIED | Notes |
|---|---:|---:|---:|---|
| math | 10 | 9 | 1 | solve (5), evaluate (3), units (2) recomputed by mathjs; non-math input honestly UNVERIFIED, no change |
| writing | 10 | 7 | 3 | tighten/expand/grammar/summarize/tone/outline/translate VERIFIED when quoted facts preserved; echo-after-retry (`repairs: 1`, no change), invented quote, and empty note correctly UNVERIFIED |
| data | 10 | 9 | 1 | total/average/percent-buffer/projection/budget/chart over tables + number list, figures independently recomputed; no-numbers input UNVERIFIED, no change |
| study | 10 | 6 | 4 | quiz questions VERIFIED only when every citation is verbatim in the source note; fake/mixed citations and empty note UNVERIFIED |
| code | 10 | 4 | 6 | VERIFIED only on clean sandbox runs (incl. 4000-char output cap case); timeout, sandbox error, non-JS language, and missing code block UNVERIFIED |
| canvas | 10 | 0 | 9 (+1 FAILED-AND-REPAIRED) | Flowchart/mindmap/list/columns built from validated JSON with expected labels, frame grouping, bound arrows; duplicate/self/reverse edges dropped and counted; invalid-JSON retry repairs once, always-invalid/empty propose nothing; check/outline modes propose no elements. Content is model judgment, so first-try success is honestly UNVERIFIED. Also LIVE-verified with the real model (11-node deploy flowchart persisted to DB) |
| slides | 10 | 0 | 9 (+1 FAILED-AND-REPAIRED) | DeckSpec JSON → 1280×720 frames in a row (element/label counts checked); quiz-at-end puts questions on the last slide and answers only in the note appendix; "shorter" clamps to 4 slides; speaker notes append-only; diagram/plot requests surface as captions; invalid-JSON retry repairs once, always-invalid proposes nothing; outline/hint/check propose no deck. Content UNVERIFIED (structure checked by builder + verifier) |
| research | 10 | 3 | 7 | VERIFIED only for from-your-notes answers whose citations all verify verbatim (incl. multi-board and gaps-listed cases); invented citations stripped + scrubbed → UNVERIFIED; mixed citations UNVERIFIED; needs-current-information refused without a model call; no matching passages → honest insufficient-evidence; general-knowledge labelled caveat; computable redirected to Math/Data; always-invalid JSON proposes nothing |
| **Total** | **80** | **38** | **40 (+2 repaired)** | |

## Bugs this eval found on its first run (46/51 incl. shape test) — fixed

1. **Study verifier was self-referential (badge integrity bug).** It checked
   each citation against `result.change.note` — original note *plus the
   generated quiz appended to it* — so every citation trivially "existed"
   (including invented ones) and fake-citation quizzes were labelled
   VERIFIED. It now checks against the original `input.context.note`.
   Also: questions with an empty `C:` passage counted as cited
   (`"".includes("")` style); empty passages no longer count, in both
   `run` and the verifier. Cases s2/s6/s9 exposed this; they now correctly
   produce UNVERIFIED (`0/1`, `1/2` evidence).
2. **Data verifier upgraded honest failures.** With no proposed change
   (no table/numbers found) its `confirmed` flag defaulted to true, flipping
   UNVERIFIED → VERIFIED and claiming "re-verified by independent
   recomputation". It now returns the result unchanged when there is no
   change. Its Total/Average check also never fired (it inspected only the
   *last* table row, which is the Count row); it now recomputes total +
   average independently from the original note and compares them to the
   appended metric rows. Case d8 exposed this.
3. **Case d6 expectation fix (not a code bug):** the projected value appears
   in the proposed note's calculations line, not in the short message, so
   the case now asserts `noteContains: ["40.00"]`.

## What this does not cover

- Live-model quality (Qwen3-4B via the sidecar): prompt adherence, JSON
  validity under the real router, latency. Needs the installed build.
- Router/classify/continue behavior is covered by their own unit tests
  (`router.test.ts`, `continue.test.ts`, `orchestrator.test.ts`), not here.
- The real Worker sandbox is covered by the production build emitting
  `codeSandboxWorker-*.js`; timing/caps are unit-tested via FakeSandbox.
