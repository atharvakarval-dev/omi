# Omi

<p align="center">
  <img src="omi-readme.png" alt="Omi logo: the Omi wordmark beside the Omi mark on black" width="680" />
</p>

<p align="center">
  <strong>Local-first AI meeting notes for software teams, connected to your IDE and codebase.</strong>
  <br />
  <sub>Capture the discussion. Find the code. Keep the context.</sub>
</p>

Omi connects consent-based meeting audio, screenshots, IDE activity, and local repository search. It turns engineering discussions into searchable notes and evidence-linked change proposals that point to relevant files and symbols. Repository indexes and recordings stay on your device; remote model inference is optional and may send selected context to the provider you configure.

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/roadmap.md">Roadmap</a> ·
  <a href="https://github.com/atharvakarval-dev/omi">Star on GitHub</a>
</p>

Omi is a public project in active development. Audio recording, screen capture, repository context, and code changes are explicit: capture requires consent, repository contents are indexed locally, and Omi proposes changes without editing source files.

## Quick start

```console
omi@local:~$ corepack pnpm install
omi@local:~$ corepack pnpm --filter @omi/desktop dev
```

### Build a Windows installer

From a Windows checkout, build signed-release candidates for both supported Windows architectures:

```console
corepack pnpm --filter @omi/desktop package:win:all
```

The x64 and ARM64 NSIS installers are written to `apps/desktop/release`. These builds are unsigned; public distribution requires an organization-owned Windows code-signing certificate and trusted release pipeline. The installer includes the Omi desktop app and local-agent executable. It does not bundle Ollama, model weights, Tesseract, or whisper.cpp. Those runtimes remain optional, user-installed dependencies; Omi must not download models or send source code remotely without explicit user configuration.

For the full web and API workspace setup—including Docker services, database migration, and workspace provisioning—continue to [Local setup](#local-setup).

## Why Omi

Engineering decisions often get separated from the code they affect. Omi is a local-first meeting notetaker and repository context tool for developers who want meeting notes linked to implementation evidence.

- **Capture engineering discussions:** Record microphone and supported system audio with explicit controls; transcribe locally with a separately installed Whisper runtime.
- **Keep visual context:** Capture a selected screen or window with permission, then review significant frames and local OCR results.
- **Find relevant code:** Index repositories on-device and search files, symbols, API routes, and dependencies from the desktop app or VS Code.
- **Connect discussion to code:** Build evidence-linked context from transcript segments, screenshots, IDE activity, and repository search. Review proposed file-level impacts with source paths and line ranges.
- **Choose local AI:** Use installed Ollama or llama.cpp models for optional analysis. Remote inference is opt-in; selected discussion text and retrieved snippets may be sent to the configured remote endpoint.

### Common questions

**What is Omi?** Omi is a local-first AI meeting notetaker for software teams. It connects meeting context with searchable local repositories so developers can revisit decisions alongside relevant code evidence.

**Does Omi upload my repository?** Repository files and the searchable source index remain local. Omi sends repository metadata to its API only when configured. If you opt into a remote model endpoint, selected discussion text and retrieved source snippets are sent to that provider.

**Can Omi change my code automatically?** No. Omi produces reviewable, evidence-linked change proposals; it does not modify repository files.

**Which editor does Omi connect to?** The current editor integration is a VS Code extension. It can index and search repository context and, during an explicitly started meeting context, share the active file path and dirty state with the local agent.

**Can I use Omi offline?** Local repository indexing and search work on-device. Transcription and AI analysis require separately installed local runtimes and models; optional backend features require the configured services.

## Repository overview

The pnpm workspace keeps the desktop app, web experience, API, local repository agent, VS Code extension, versioned contracts, and provider-neutral connector interfaces in independently deployable packages.

The desktop repository workspace exposes lazy directory browsing, file and symbol search, indexed-state indicators, Git working-tree indicators, Git diff viewing, and verified open-in-VS-Code actions. Repository contents remain local and directory/file responses are resolved only inside the registered repository root.

## Workspace layout

- apps/frontend: React web experience.
- apps/desktop: Electron desktop shell, local-agent lifecycle, explicit screenshot capture, and local session timeline.
- apps/backend: NestJS API, tenant-scoped event ledger, and transactional outbox.
- apps/local-agent: local repository indexing, API registration, and retrieval CLI.
- apps/vscode-extension: repository indexing/search and opt-in active-file context capture.
- packages/contracts: canonical versioned events, repository indexing, retrieval, and readiness schemas.
- packages/repository-engine: local AST/framework analysis, dependency graph, and SQLite/FTS5 persistence.
- packages/context-engine: snapshot-aware exact, symbol, endpoint, dependency, and lexical retrieval.
- packages/context-fusion: local deterministic discussion segmentation, provenance-linked multimodal evidence, ambiguity and conflict candidates, and persistent engineering context packages.
- packages/ai-providers: provider-neutral structured generation with local Ollama, llama.cpp, and mock adapters.
- packages/model-runtime: hardware profiling, installed-model selection, and bounded inference scheduling.
- packages/transcription-engine: durable local transcription jobs, whisper.cpp provider, and timestamped editable transcripts.
- packages/intelligence-engine: evidence-grounded requirements, impact proposals, validation, and local job persistence.
- packages/evaluation: starter dataset and model comparison metrics; the initial dataset is not large enough for quality claims.
- packages/capture-sdk: versioned audio and screen-capture/consent interfaces.
- packages/visual-engine: deterministic screenshot significance, bounded local Tesseract OCR, and durable visual evidence jobs.
- packages/artifact-store: local content-addressed media store with integrity checks and retention pruning.
- packages/connector-sdk: IDE, repository, capture, AI, and output interfaces.
- infrastructure/docker: local PostgreSQL/pgvector and Redis services.
- docs: architecture and phased delivery plan.

## Requirements

Node.js 24 or newer (below 27), Corepack with pnpm 12, Git, VS Code, and Docker Desktop for backend integration tests. Electron desktop builds target Windows NSIS; other platforms need separately validated packaging targets.

## Local setup

1. Copy .env.example to .env and review the local-only credentials.
2. Run corepack pnpm install.
3. Start infrastructure with corepack pnpm infra:up.
4. Apply the database schema with corepack pnpm --filter @omi/backend db:migrate.
5. Provision the first workspace and installation with corepack pnpm --filter @omi/backend installation:create -- "Personal" "Default workspace" "VS Code". Save the one-time token and workspace ID printed by the command.
6. Start the API and web app with corepack pnpm dev. The web app runs at http://127.0.0.1:5173, the API at http://127.0.0.1:4000, and development API docs at http://127.0.0.1:4000/api/docs.
7. Open the repository in VS Code, open apps/vscode-extension, and press F5 to start an Extension Development Host. Run Omi: Configure Connection, then Omi: Index and Connect Repository, then Omi: Start Meeting Context.

The local agent maintains a local SQLite index at `%USERPROFILE%/.omi/repository-index.sqlite` (override with `OMI_DATA_DIR`). `.omi/index.json` in each repository remains a small path/hash inventory for compatibility. Source files and the FTS index stay on the machine; authenticated snapshot reports contain only counts, framework names, branch/commit identifiers, and hashes. The scanner honors nested `.gitignore` and `.ignore` files, skips dependency/generated/binary/secret files and symlinks, and enforces local repository roots. During an explicitly started meeting context, the VS Code extension sends relative active-file paths and dirty state. Audio and screenshots require separate user consent and remain local.

For CLI indexing and local retrieval, run `corepack pnpm --filter @omi/local-agent build`, then `corepack pnpm --filter @omi/local-agent start -- index <repository-path>`. Search with `corepack pnpm --filter @omi/local-agent start -- search <repository-id> "GET /api/users"`; pass a local or server-issued repository ID. To register metadata with the API, set `OMI_API_URL` and `OMI_INSTALLATION_TOKEN` in that process environment. In VS Code, run **Omi: Search Repository Context** to search local evidence and open its file/line.

## Local Intelligence v1

Open **Engineering Notes** to revisit completed local analyses and inspect proposed changes, source evidence, and questions. Press **Ctrl+K** to switch workspace pages or *_Ctrl+\*_ to toggle the expanded sidebar.

Run `node apps/local-agent/dist/omi-agent.cjs propose <engineering-note-id>` after building the workspace. Use the note's `id` from the analysis job output. The command reads a completed note, selects an installed local Ollama model within the memory budget, and prints a JSON proposal for review. The model can request excerpts from verified evidence saved with that note. The Omi-owned loop and policy live in `packages/execution-harness`. Autonomous repository edits, command execution, and remote approvals require further implementation. See the [execution workspace plan](docs/execution-workspace-plan.md).

The Intelligence screen and local-agent CLI can turn a technical discussion into requirements, retrieve bounded code evidence from selected local repositories, and propose file-level changes with paths, symbols, line ranges, repository IDs, and snapshot IDs. A deterministic validator rejects file references that do not match retrieved evidence. The system labels unresolved or inferred proposals; it does not edit source files.

Start the local API with `corepack pnpm --filter @omi/local-agent build` followed by `corepack pnpm --filter @omi/local-agent start -- serve`. It binds to `127.0.0.1`, prints a random bearer token once, and stores it with the local index data. Paste that token and the selected local repository IDs into the Intelligence screen. Keep the token private. The browser origin allowlist defaults to Vite's localhost ports and can be changed with `OMI_FRONTEND_ORIGINS`.

Omi never downloads model files. Install and start Ollama or a llama.cpp server yourself, then configure `OMI_MODEL_PROVIDER=ollama` (default) or `OMI_MODEL_PROVIDER=llama-cpp`; optional variables are `OMI_OLLAMA_ENDPOINT`, `OMI_LLAMA_CPP_ENDPOINT`, and `OMI_MODEL_ID`. Provider endpoints are loopback-only unless `OMI_ALLOW_REMOTE_INFERENCE=true`; remote endpoints must use HTTPS. Remote inference sends selected discussion text and retrieved source snippets to that endpoint, so keep the opt-in disabled for local-only work. Without an installed compatible model, indexing, retrieval, and evidence-only notes remain available.

The model registry includes Qwen3.5 0.8B, 2B, 4B, and 9B candidates. Weight sizes and RAM thresholds are rough scheduling estimates, not measured runtime guarantees; actual memory and quality vary by quantization, context, provider, and device. There are no embeddings, cloud repository indexing, or autonomous code modifications in this milestone.

## Review an approved JavaScript patch

Build the workspace and run `node packages/execution-harness/review-patch.e2e.mjs` for a complete disposable example. It creates a repository, previews the patch, approves the fixture, runs a JavaScript module test, prints the diff, and checks that a conflicting uncommitted edit survives.

For your own repository, prepare a JSON plan with `schemaVersion` set to `"1.0"`, the full Git HEAD hash as `baseCommit`, and the unified diff text as `patch`. List all required repository-relative JavaScript files in `modules`, the editable subset in `writable`, and the test entry modules in `tests`. Each test entry exports a synchronous `test()` that returns `true` on success. Relative imports resolve against the approved modules. The runner supports edits to existing regular UTF-8 `.js` and `.mjs` files. Test entry points are read-only.

```powershell
node apps/local-agent/dist/omi-agent.cjs review-patch A:\project plan.json
# Inspect the repository, base commit, scope, tests and patch in the preview.
$report = node apps/local-agent/dist/omi-agent.cjs review-patch A:\project plan.json --approve <reviewed-digest> | ConvertFrom-Json
$report.tests
$report.diff
```

The digest binds the local approval to the exact plan and repository path. Application takes place in a disposable Git index populated from committed blobs. Review output includes the actual resulting diff, even when assertions fail. Save that output to retain it. QuickJS runs each entry in a fresh WebAssembly runtime with a 16 MiB heap and a 1.5 second execution deadline. Node APIs, package scripts and shell commands are outside this runner's capabilities. The `propose` command still produces a textual plan. Patch approval uses a separately supplied diff.

## Desktop audio capture and local transcription

The Windows desktop can capture a selected microphone and, on Windows, desktop system output as separate tracks. Omi asks for consent separately for each source and keeps a tray recording indicator visible. An AudioWorklet downmixes and resamples to 16 kHz mono PCM off the UI thread. Transfer batches and persistence queues are bounded; if backpressure drops samples, the timeline records a discontinuity and later audio continues. Audio is persisted as independent 2, 3, or 5-second WAV artifacts linked to the local session timeline. Processing can be live, deferred until stop, or capture-only. Audio files stay in the desktop data directory and are never uploaded by this workflow. `OMI_ARTIFACT_MAX_DISK_MB` sets the local artifact quota (default 2048 MB).

Omi does not install whisper.cpp or download model files. To enable transcription, install a whisper.cpp CPU build and a compatible model yourself, then set `OMI_WHISPER_CPP_PATH` to the executable and `OMI_WHISPER_MODEL_PATH` to the model file in the environment used to launch Omi. `OMI_WHISPER_THREADS` defaults to 2 and is capped at 4. The scheduler estimates Whisper memory at 1536 MB by default; tune `OMI_WHISPER_MEMORY_MB` for the selected model. The transcription engine shares the local agent's single-concurrency memory scheduler with inference. Before Whisper runs, Omi unloads only the Ollama model selected by `OMI_MODEL_ID`; it leaves unrelated Ollama models alone. Deferred work is retried as local resources become available. Without a configured local runtime and model, capture remains available and jobs report the missing configuration. Current compatibility of whisper.cpp binaries with Windows ARM64 and target-device performance have not been verified. A configured llama.cpp server has no unload API in the current adapter, so memory checks and single-job execution still apply but server-side model release is not confirmed.

Transcripts contain timestamped segments linked to their source audio chunk. Corrections are saved as immutable revisions. Artifact retention defaults to 30 days; configure `OMI_ARTIFACT_RETENTION_DAYS` before launching the desktop or choose retention per session in the desktop controls. Sessions can be deleted from the UI; deletion removes their transcript data and unreferenced audio artifacts. System-audio capture records desktop output and may include any application making sound.

## Desktop sessions and local model evaluation

The desktop app owns a loopback local-agent process and persists sessions and versioned timeline events locally. Alongside one-time, user-confirmed screenshots, a user can authorize one specific screen or window for automatic sampling, choose a 1–30 second interval and significance threshold, and pause or stop capture at any time. The monitor uses low-resolution perceptual hashes and IDE/window context to decide which candidate frames need saving; the local visual engine runs OCR and final significance scoring without an LLM. Insignificant candidates are discarded. Significant images, OCR text, and inferred repository matches remain local and can be reviewed on the session timeline. OCR matches are ranked candidates, not proof that a displayed screen came from a particular source file.

Omi does not install Tesseract or download language data. To enable screenshot OCR, install Tesseract and its language data yourself. Set `OMI_TESSERACT_PATH` when `tesseract` is not on `PATH`, `OMI_TESSDATA_DIR` when language data is outside the runtime's default location, and `OMI_OCR_LANGUAGE` for the language code (default `eng`). `OMI_OCR_MEMORY_MB` sets the scheduler's memory estimate (default 512 MB), and `OMI_OCR_MAX_PENDING` bounds pending jobs per session (default 40). Without Tesseract, screen capture and local evidence remain available, while OCR jobs report that the local runtime is not configured. Screenshots and audio artifacts are content-addressed and stored under Electron's user-data folder; source text, OCR content, and artifact files are not uploaded by this workflow. The desktop tray indicates active audio or screen capture. A session can be started/stopped from the desktop UI, and the VS Code extension can submit analysis requests to the local agent and open verified file references.

Run the desktop shell in development with `corepack pnpm --filter @omi/desktop dev`. Build the Windows installer with `corepack pnpm --filter @omi/desktop package:win`. The package task builds all workspaces and the local-agent executable first. The packaged agent starts with CPU-only inference by default; set `OMI_FORCE_CPU=false` only when you deliberately want to permit Ollama GPU offload. Electron's renderer uses a restricted `omi://app` origin, a sandboxed preload, context isolation, and an explicit IPC allowlist.

To compare models already installed in Ollama, run `corepack pnpm --filter @omi/evaluation benchmark`. It runs the five-case smoke set, sends `num_gpu=0`, samples Ollama/llama.cpp server processes, and writes measurements to `benchmarks/`. Use `-- --full` to run the 50-case fixture-grounded corpus. The larger corpus is manually reviewable but is not yet independently human-adjudicated; results must not be treated as quality claims until reviewed. Omi checks installation and never downloads missing models. The output records hardware, end-to-end latency, streamed time-to-first-token, throughput, retrieval recall, evidence validity, unsupported claims, JSON validity, and inference-process CPU/memory when the OS exposes those measurements. CPU metrics may be `null` when the server process could not be sampled.

Repository indexing reports use the installation-authenticated `/api/v1/repositories/:id/snapshots` endpoint. The API stores tenant-scoped snapshot metadata and exposes `/api/v1/repositories/:id/snapshots/latest`; it never receives source text. Apply the added migration with the regular `db:migrate` command.

## Development checks

```console
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
corepack pnpm format:check
git diff --check
```

See docs/architecture.md and docs/roadmap.md for system boundaries and the remaining product phases.

## Multimodal context fusion

`@omi/context-fusion` builds deterministic, local engineering context packages from a session's transcript and revisions, significant screenshots/OCR, IDE timeline events, and indexed repository evidence. Packages retain session-relative offsets, source references, confidence labels, and a source fingerprint. Proximity between a discussion and a screenshot or active file is marked as a candidate relationship; it is never treated as proof.

In the desktop session view, use **Build context** after transcript evidence is available. Review and correct discussion text, inspect evidence and unresolved references, then explicitly choose **Analyze in Intelligence** for a discussion. Only that selected segment is submitted to the existing local Intelligence engine, bounded by the package token budget. No session-wide automatic model analysis or repository source upload is performed.

Packages and jobs are persisted in the local SQLite database and removed when their session is deleted. Changes to source timelines, transcript revisions, or available artifacts make the package stale; rebuild it before analysis. Discussion text can be corrected, split at the editor cursor, or merged with an adjacent segment. Current limitations: segmentation is deterministic and heuristic, entity linking is limited to statically searchable file/symbol/endpoint names, conflict detection only flags simple lexical polarity candidates for human review, and older repository snapshots are only referenced when captured in session events or retrieval results. No quality benchmark is claimed yet; the package tests cover core provenance, edits, gaps, conflict candidates, staleness, and persistence.
