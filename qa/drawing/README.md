# Drawing gallery (Stage 4)

25 prompts spanning all 21 `DiagramSpec` kinds (16 core + plot/chart/geometry/formula/illustration).
Specs live in `gallery.json` (`{id, title, prompt, spec}`); the natural-language `prompt` is what a
user would type in the Canvas-tasks skill (or via Copilot `delegate_skill`).

## Rubric (per rendered prompt)

| Criterion | Check |
|---|---|
| Legible | No `label-overflow` issues; label estimated width fits its box |
| No overlap | No pairwise shape overlaps (Venn `allowOverlap` exempt) |
| Correct content | Every spec node/edge/value present; `droppedEdges = 0` |
| Consistent style | Palette fonts ≥ 14 for labels (titles 20/28), clean rendering (roughness 0) |
| Bound arrows | No `unbound-arrow` issues |

## Headless gate

`src/lib/__tests__/drawingGallery.test.ts` validates all 25 specs against the Zod schema, renders
them deterministically (`renderSpec`), and asserts the rubric's programmatic lines (legible,
no overlap, correct content counts, bound arrows). Run: `npx vitest run src/lib/__tests__/drawingGallery.test.ts`.

## Live runs

Live model-driven renders (prompt → model spec → critique → proposal → Accept) are scored with
screenshots in `qa/DRAWING_GALLERY.md`. Case #1 is the Stage 0 "learning ML flowchart" regression.

## Cases

| # | Id | Kind | Prompt (short) |
|---|---|---|---|
| 1 | 01-ml-flowchart | flowchart | Learning ML: collect → clean → split → train → evaluate → deploy/tune |
| 2 | 02-mindmap-photosynthesis | mindmap | Photosynthesis branches: inputs/process/outputs/importance |
| 3 | 03-sequence-api | sequence | API request lifecycle Client→Gateway→Auth→Service→Database |
| 4 | 04-er-blog | er | Blog schema: User/Post/Comment/Tag |
| 5 | 05-class-library | class | Library: Member, Book, Loan |
| 6 | 06-org-company | org | CEO → CTO/CFO → teams |
| 7 | 07-timeline-ww2 | timeline | WWII key events 1939–1945 |
| 8 | 08-gantt-launch | gantt | Product launch over 12 weeks |
| 9 | 09-kanban-sprint | kanban | Backlog / In Progress / Review / Done |
| 10 | 10-table-planets | table | Inner planets data table |
| 11 | 11-tree-filesystem | tree | home/Documents/Pictures/Code tree |
| 12 | 12-graph-social | graph | Friend network Ana/Ben/Cy/Dee |
| 13 | 13-venn-pets | venn | Cats vs Dogs |
| 14 | 14-concept-water-cycle | concept | Water cycle concept map |
| 15 | 15-matrix-swot | matrix | SWOT of a coffee shop |
| 16 | 16-cycle-pdca | cycle | PDCA loop |
| 17 | 17-plot-quadratic | plot | y = x² − 3x + 2, x ∈ [−1, 4] |
| 18 | 18-plot-trig | plot | sin(x) and cos(x) together |
| 19 | 19-chart-bar-sales | chart (bar) | Quarterly sales |
| 20 | 20-chart-pie-budget | chart (pie) | Monthly budget allocation |
| 21 | 21-chart-line-temp | chart (line) | Average temperature by month |
| 22 | 22-chart-scatter | chart (scatter) | Height vs weight points |
| 23 | 23-geometry-triangle | geometry | Triangle ABC with angle at A |
| 24 | 24-formula-quadratic | formula | Quadratic formula via MathJax SVG |
| 25 | 25-illustration-house | illustration | Simple house SVG, sanitized |
