# Architecture

Omi uses a local-first, event-driven architecture with capture, intelligence, and experience layers.

## Stable boundaries

- Capture: Electron and IDE adapters emit canonical events; they do not orchestrate AI work.
- Local runtime: owns workspace discovery, local repository indexing, Git context, local persistence, offline buffering, and cloud synchronization.
- Backend: authenticates installations, validates versioned contracts, persists events and an outbox entry atomically, and dispatches idempotent jobs.
- Workers: consume event references from queues and store results. Audio, vision, repository, embedding, and reasoning workloads can scale independently.
- Experience: web and IDE clients use REST/WebSocket APIs and shared contracts; UI adapters do not duplicate business logic.

## Compatibility rules

Cross-process messages include a schema version and stable event ID. Additive changes stay within a version; breaking changes introduce a new version and a compatibility window. Connectors declare capabilities, permissions, and supported platforms. Provider SDKs stay behind connector interfaces.

## Data and privacy

Repository indexing is local-first. Cloud inference receives only selected, redacted evidence after explicit configuration. Tenant ownership is derived from authentication. Media uses signed object-storage uploads; large binaries never go through queues.

The desktop artifact store keeps content-addressed media bytes once while keeping a separate artifact reference per session. Retention, deletion, and session validation apply to those session-scoped references, so a repeated screenshot in another session cannot inherit the first session's identity or retention policy.

## Delivery guarantees

The event ledger and outbox use one database transaction. The dispatcher uses leases and stable job IDs, so dispatch is at-least-once and consumers must be idempotent. Liveness stays independent of dependencies; readiness reports database and queue health separately.

## Local assistant v2

### Pi tool sessions

When a local Ollama model fits the scheduler budget, Omi uses Pi Agent Core to run its tool loop through Omi's loopback-only provider adapter. The model chooses whether to inspect directories, read indexed excerpts, search code, or use selected meeting context. Omi pins each tool session to the selected snapshots, bounds the returned data, and records tool activity with the job.

Explicit implementation requests can expose a plan-proposal tool. It requires evidence read in the same session and creates a plan for approval. After approval, Pi can inspect and stage edits within the approved scope. Omi applies those edits and verifies them in the isolated checkout. Snapshot-backed overview and folder listings remain available under memory pressure.

To enable native pnpm verification for TypeScript, set `OMI_TYPESCRIPT_EXECUTION_ROOT` to the trusted Omi checkout before starting the agent or Electron. This authorizes host package scripts for that checkout. The worker builds a separate checkout from the approved commit, installs its lockfile offline without install scripts, runs the affected package's checks, and retains the verified diff for review.

The web and Electron composers submit messages to `/api/v2/intelligence/jobs`. The existing local SQLite job runner owns cancellation and persistence for both versions. The v1 discussion endpoint continues to accept explicit requests for implementation analysis.

The assistant routes intent before repository retrieval. Greetings and snapshot-backed project overviews complete without a model. Repository questions use scoped evidence, meeting questions use selected transcript excerpts, and explicit plans use the existing planning engine. Free-form requests that cannot be classified confidently remain read-only. Follow-ups reuse context only when the preceding job has the same repository and meeting scope.

During indexing, Omi stores bounded project metadata from README, manifest, and configuration files with the immutable snapshot. Re-index repositories created before v2 to populate this metadata. Local job results include execution metadata such as strategy, context budget, model selection, fallback reason, and elapsed time.

Assistant inference uses supported installed local models and the shared scheduler. When resources are constrained, the assistant can return indexed facts, excerpts, or a partial response. The v2 assistant does not send repository or transcript context to remote models.

Execution is separate from intent classification. For a registered repository, a user can preview a JavaScript patch plan and approve its exact digest. The existing isolated runner executes the approved checks against committed source and returns a diff. The working repository and Git index are preserved.

### Approving a generated plan

The local agent previews the persisted note against its latest indexed snapshot and exact Git commit. It displays the writable JavaScript modules and separate verification modules before approval. Approval inserts the immutable authorization, runnable queue row, and initial events in one SQLite transaction. Repeated approval of the same note and digest returns the same execution.

The server-owned worker claims one job at a time with a renewable lease. It shares the inference scheduler, uses only a local model, and accepts structured replacement contents for the approved file paths. The isolated runner writes the resulting files to a private checkout and executes the listed synchronous `test()` exports in a JavaScript sandbox. Successful checkouts and their diffs are retained for review. The original working tree and index are preserved.

The renderer reads durable execution events by sequence cursor through the loopback API or Electron bridge. Blocked jobs can be retried. If a worker stops after claiming a job, the expired lease marks it interrupted and requires a fresh plan before any further writes. A queued job remains eligible for a worker after restart.

# Repository Intelligence v1

The local `@omi/repository-engine` indexes only source files admitted by its repository root and ignore/secret policy. It extracts TypeScript/JavaScript symbols, imports/exports, framework evidence, NestJS/Express routes, frontend static HTTP calls, dependency injection, and statically visible Mongoose model use. Adapters expose API version `1.0`; each relationship carries `verified` or `inferred` confidence.

Snapshots are derived from the source path/hash inventory, package manifests, TypeScript configuration, Git branch, and Git commit. A changed snapshot reuses unchanged file versions and symbol/dependency records; SQLite transactions write new snapshot membership atomically. Local FTS5 and source contents remain in the user data directory. The separate `@omi/context-engine` returns ranked, snapshot-aware evidence with repository ID, actual relative path, line range, content hash, and confidence; it has no embeddings or network calls. Cross-repository API linking currently requires exact static HTTP method/path matches.

The NestJS backend receives installation-authenticated snapshot metadata only and applies existing tenant/workspace checks and RLS. It has no endpoint that reads source files. The agent's CLI and VS Code search commands query the local SQLite database directly.

SQLite uses Node's built-in `node:sqlite` to avoid native addon installation/build failures across Windows ARM64 and other developer environments. This requires the supported Node 24+ baseline and currently uses an API Node documents as release candidate; production packaging should re-evaluate this dependency's stability and migration/backup story.

## Local Intelligence v1

`@omi/ai-providers` defines a structured-generation interface with Ollama, llama.cpp, and mock implementations. `@omi/model-runtime` profiles host memory and CPU, chooses only installed models, estimates memory conservatively, and defers work that exceeds its scheduler budget. Candidate weight and memory values are estimates; the current registry does not claim hardware benchmarking. Models are managed by the user and are never downloaded by Omi.

`@omi/intelligence-engine` decomposes discussion text, retrieves source evidence through `@omi/context-engine`, and validates proposed references against repository IDs, snapshots, paths, and evidence IDs before presenting changes. Discussion text and snippets are marked as untrusted prompt data. SQLite persists local jobs and notes. The local agent exposes an authenticated loopback API for the web client; a random bearer token is stored beside the local database, requests have a body limit, and browser origins are allowlisted. A user may explicitly configure an HTTPS remote inference endpoint; in that mode selected discussion text and source evidence leave the machine for that provider. Source contents are never sent to the Omi backend.

The evaluation runner has a five-case smoke set and a 50-case fixture-grounded corpus. The latter is prepared for manual review but is not independently human-adjudicated. It measures relevant-file recall, requirement-count accuracy, evidence-reference validity, unsupported claims, structured-output validity, end-to-end latency, streamed time-to-first-token, token throughput, and client/server process CPU and memory where the operating system permits sampling. Ollama requests set `num_gpu=0`; benchmark output records the hardware profile and nulls unavailable server measurements. Results are diagnostic until the fixture corpus has been reviewed and benchmarked on target hardware.

## Desktop capture foundation

The Electron main process owns one loopback-only local-agent child process, a SQLite session store, and a separate local artifact store. Its custom `omi://app` origin applies a restrictive content security policy; window navigation is origin-checked, Node integration is disabled, and a sandboxed preload exposes only typed, allowlisted IPC functions. The local-agent bearer token is generated and persisted locally, with a safeStorage-encrypted desktop credential copy when OS encryption is available. The agent remains independently usable from the CLI.

Sessions and timeline events use versioned shared contracts. Screens/window names are listed only after a one-time native consent prompt, and a second prompt is required before an image is captured. Captures are SHA-256 addressed, MIME-signature checked, atomically written, and integrity-checked when read. Artifacts are never uploaded by this integration. Audio capture uses separate microphone and Windows system loopback tracks, an explicit native consent prompt for each source, a tray recording indicator, and bounded mono PCM/WAV chunks. Audio source, chunk sequence, offset, hash, silence flag and local-only status are linked to the session timeline. The renderer uses an AudioWorklet to resample and downmix off the UI thread, transfers bounded batches with acknowledgements, persists complete chunks in order, and records dropped samples as timeline discontinuities. Transcription jobs and immutable transcript revisions share the local repository SQLite database; the local agent reads referenced audio artifacts by ID and schedules whisper.cpp work on the same single-concurrency memory-aware scheduler used by local inference. Before Whisper runs, Omi unloads only the configured `OMI_MODEL_ID` from Ollama, leaving other daemon models untouched, then checks available memory; its default Whisper estimate is configurable with `OMI_WHISPER_MEMORY_MB`. Jobs recover after restart and retry while memory is unavailable. The current llama.cpp adapter has no server-side unload operation. No model/runtime is downloaded; configure `OMI_WHISPER_CPP_PATH`, `OMI_WHISPER_MODEL_PATH`, and optionally `OMI_WHISPER_THREADS` to use an installed CPU runtime. The UI shows source meters, duration, processing mode, runtime status, progress, timestamped segments, playback and correction. Retention uses the artifact store's `OMI_ARTIFACT_RETENTION_DAYS` policy.

Automatic screen capture is separately opt-in and bound to the one screen or window selected by the user; it never switches to another source when the selected one disappears. A low-resolution perceptual hash and IDE/window context identify candidate changes before a higher-resolution frame is read. `@omi/visual-engine` uses a deterministic significance score and a durable, bounded OCR queue coordinated with audio and inference through the local resource scheduler. OCR runs through a user-installed Tesseract CLI (`OMI_TESSERACT_PATH` and optional `OMI_TESSDATA_DIR`); no runtime or language data is downloaded. Only significant screenshots are retained. OCR-to-repository links are ranked local retrieval candidates and always labeled inferred; temporal proximity or visible UI text alone is not proof of source attribution. Screenshot bytes and OCR text remain in local storage. The monitor exposes pause, resume, stop, queue/runtime status, and a per-session capture bound. Windows loopback capture is selected by Electron's display-media handler and currently captures desktop output; it does not isolate individual applications. Audio/screen device behavior, Windows ARM64 support, Tesseract compatibility, and CPU/memory performance remain to be verified on target devices.

The VS Code extension can configure a local-agent connection, submit repository analysis, cancel a job, show results, and open a verified change reference only after checking that the path stays within an indexed repository. During an explicitly started desktop session, editor file/dirty-state changes can be recorded as timeline context; source selections and file contents are not sent as timeline events.

# Local engineering notes and proposal boundaries

The Engineering Notes view reads completed notes from the local intelligence job store. The local agent exposes a bounded page through an authenticated loopback route. Electron forwards this request through a dedicated preload method and injects the local agent credential in the main process.

The Omi-owned harness passes prior model responses and tool results through a provider-neutral interface. File-read requests require a repository and snapshot listed in the execution scope. A real file tool must separately verify canonical filesystem paths and authorized contents. Command execution, checks and patch application are denied by the scaffold policy. A text response advances the proposal to final review without recording checks or diff validation.
