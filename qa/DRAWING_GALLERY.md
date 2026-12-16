# Drawing gallery — scoring (Stage 4)

Rubric per prompt (see `qa/drawing/README.md`): **legible** (no label overflow), **no overlap**,
**correct content** (all spec nodes/edges/values present, `droppedEdges = 0`), **consistent style**
(palette, ≥14px labels, titles 20/28), **bound arrows**.

Verification method: the agent cannot view screenshots (no vision input), so scoring is
programmatic — deterministic `renderSpec` output + `critiqueElements` (headless), and for live
runs the persisted canvas JSON / DOM proposal text via CDP. Screenshots are captured for human
review. Live generation uses Bonsai 2.5 27B Q2_0 on RTX 3060: structured calls take ~30–90s
(reasoning-token variance is large), vision-attached calls longer.

## Headless (all 25 specs, `drawingGallery.test.ts`)

All 25 cases PASS every rubric line programmatically: schema-valid, render non-empty,
0 dropped edges, 0 critique issues (no overflow / small fonts / unbound arrows / overlaps).
Case 7 (timeline) initially failed label-overflow — layout measured label-only at 15px with
fixed 200px cards; fixed to measure the full date+label at 16px with per-card widths.

## Live model-driven runs (prompt → spec → critique → proposal → Accept)

| Case | Kind | Live result | Evidence |
|---|---|---|---|
| 01 ML flowchart | flowchart | **PASS** (×2 runs) | Run A: 17 elements (7 shapes/7 connectors), "Passed first validation". Run B (binding fix): 20 elements (9/9), 9/9 arrows fully bound in persisted JSON, shape-side `boundElements` OK. Shots: `shots/01-proposal.png`, `shots/01-accepted.png` |
| 17 quadratic plot | plot | **PASS** | 50 elements (1 shape/0 connectors), kind "plot"; board grew by lines/freedraw/texts. Shot: `shots/17-plot.png` |
| 24 quadratic formula | formula | **PASS** (after fix) | Image element `customData.latex = x = \frac{-b \pm \sqrt{b^2-4ac}}{2a}`, 299×76, file registered in canvas `files`. Shots: `shots/24-formula-proposal.png`, `shots/24-formula.png` |
| edit_elements ("move Deploy box") | edit | **FAIL (live)** | Copilot called `describe_canvas`, then step-2 call exceeded the 300s client timeout twice (`FAILED-AND-REPAIRED`, "could not reach the local AI server"). Deterministic `applyEditOp` tests pass; live agent latency on the 27B is the blocker |

Cases 2–16, 18–23, 25 were not run live (27B latency: ~1–3 min per turn); their deterministic
renders pass the full rubric headlessly.

## Defects found & fixed during live verification

1. **Grammar 500 on the 21-kind schema** — llama-server rejected `$ref #/$defs/...` nested under
   `anyOf[i]` and `prefixItems`/`items:false` tuples (geometry). Fix: merge sub-schema `$defs`
   to the document root + convert `prefixItems`→`items` (`types.ts` `toLlamaCompat`); unit test
   asserts root-resolvable refs and no boolean schemas. Verified live: HTTP 200, valid spec JSON.
2. **Arrow bindings dropped by `convertToExcalidrawElements`** — persisted arrows had null
   `startBinding/endBinding` (bindings survive storage round-trips; conversion drops them).
   Fix: `restoreArrowBindings()` re-attaches from skeletons at all three conversion sites
   (skill materialize, templates, legacy flowchart). Verified live: 9/9 bound.
3. **MathJax CSP `eval` block** — `mathjax-full/js/components/version.js` runs
   `eval('require')` when `PACKAGE_VERSION` is undefined → CSP EvalError. Fix: Vite `define`
   `PACKAGE_VERSION='"3.2.1"'` selects the constant branch; CSP unchanged. Loader now also
   surfaces the underlying import error instead of a generic message.
4. **Timeline label overflow** (headless) — see above.

## Operational notes

- Client-side abort does **not** stop llama-server generation; the single slot stays busy and
  later calls queue behind the zombie (~2–3 tok/s effective). ↻ Restart in the chat header
  clears it. Observed twice during long live turns.
- First live case-#1 attempt (pre-fix) failed honestly: grammar 500 → plain-completion fallback
  → prose → parse failure after repair, canvas untouched, `UNVERIFIED` badge with evidence.
- Probe boards created during verification were removed; the pre-existing board's test elements
  were stripped (187 elements remain, 0 test artifacts, files map cleaned).
