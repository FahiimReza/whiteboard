# Third-party licenses recorded in this repo

License texts for bundled/downloaded third-party components, recorded verbatim
with provenance headers. The in-app **Settings → Licenses** screen is generated
from the lockfiles by `scripts/gen-credits.mjs`; these files are the durable
record for the two non-lockfile components:

| File | Component | License | Source |
|---|---|---|---|
| `llama.cpp-LICENSE.txt` | llama.cpp `llama-server` (bundled sidecar, build 13269) | MIT | https://github.com/ggml-org/llama.cpp/blob/master/LICENSE |
| `Qwen3-4B-Instruct-2507-LICENSE.txt` | Qwen3-4B-Instruct-2507 base model (the app downloads bartowski's Q4_K_M GGUF quantization of it at first run) | Apache-2.0 | https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507/raw/main/LICENSE |
| `dagre-LICENSE.txt` | `@dagrejs/dagre` (Stage 4 diagram layout; lockfile dep, also in generated credits) | MIT | copied from `node_modules/@dagrejs/dagre/LICENSE` (2026-12-16) |
| `d3-hierarchy-LICENSE.txt` | `d3-hierarchy` (Stage 4 tree/mindmap layout; lockfile dep) | ISC | copied from `node_modules/d3-hierarchy/LICENSE` (2026-12-16) |
| `mathjax-full-LICENSE.txt` | `mathjax-full` (Stage 4 canvas formulas via lazy import; lockfile dep) | Apache-2.0 | copied from `node_modules/mathjax-full/LICENSE` (2026-12-16) |

Notes:

- The bartowski GGUF repo's README carried no separate license field when
  recorded (2026-12-15); the base model's Apache-2.0 license above is the
  recorded terms for the weights being quantized.
- The app's own code is MIT — see `/LICENSE`.
- JSZip is dual-licensed `(MIT OR GPL-3.0-or-later)`; this project uses it
  under the MIT terms (see the generated credits list).
