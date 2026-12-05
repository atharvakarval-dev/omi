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

## Delivery guarantees

The event ledger and outbox use one database transaction. The dispatcher uses leases and stable job IDs, so dispatch is at-least-once and consumers must be idempotent. Liveness stays independent of dependencies; readiness reports database and queue health separately.

# Repository Intelligence v1

The local `@omi/repository-engine` indexes only source files admitted by its repository root and ignore/secret policy. It extracts TypeScript/JavaScript symbols, imports/exports, framework evidence, NestJS/Express routes, frontend static HTTP calls, dependency injection, and statically visible Mongoose model use. Adapters expose API version `1.0`; each relationship carries `verified` or `inferred` confidence.

Snapshots are derived from the source path/hash inventory, package manifests, TypeScript configuration, Git branch, and Git commit. A changed snapshot reuses unchanged file versions and symbol/dependency records; SQLite transactions write new snapshot membership atomically. Local FTS5 and source contents remain in the user data directory. The separate `@omi/context-engine` returns ranked, snapshot-aware evidence with repository ID, actual relative path, line range, content hash, and confidence; it has no embeddings or network calls. Cross-repository API linking currently requires exact static HTTP method/path matches.

The NestJS backend receives installation-authenticated snapshot metadata only and applies existing tenant/workspace checks and RLS. It has no endpoint that reads source files. The agent's CLI and VS Code search commands query the local SQLite database directly.

SQLite uses Node's built-in `node:sqlite` to avoid native addon installation/build failures across Windows ARM64 and other developer environments. This requires the supported Node 24+ baseline and currently uses an API Node documents as release candidate; production packaging should re-evaluate this dependency's stability and migration/backup story.

## Local Intelligence v1

`@omi/ai-providers` defines a structured-generation interface with Ollama, llama.cpp, and mock implementations. `@omi/model-runtime` profiles host memory and CPU, chooses only installed models, estimates memory conservatively, and defers work that exceeds its scheduler budget. Candidate weight and memory values are estimates; the current registry does not claim hardware benchmarking. Models are managed by the user and are never downloaded by Omi.

`@omi/intelligence-engine` decomposes discussion text, retrieves source evidence through `@omi/context-engine`, and validates proposed references against repository IDs, snapshots, paths, and evidence IDs before presenting changes. Discussion text and snippets are marked as untrusted prompt data. SQLite persists local jobs and notes. The local agent exposes an authenticated loopback API for the web client; a random bearer token is stored beside the local database, requests have a body limit, and browser origins are allowlisted. A user may explicitly configure an HTTPS remote inference endpoint; in that mode selected discussion text and source evidence leave the machine for that provider. Source contents are never sent to the Omi backend.

The five-case evaluation dataset is a smoke-test starter only, not a manually adjudicated benchmark. It measures relevant-file recall, evidence-reference validity, unsupported references, structured outputs, end-to-end latency, and client-process CPU time. Since inference providers such as Ollama run in another process, this CPU figure does not measure model-server CPU use. Expand and manually verify the cases on target machines before using its results to recommend model sizes. The web UI is integrated in this milestone; the VS Code extension continues to provide indexing and retrieval and does not yet expose the analysis workflow.
