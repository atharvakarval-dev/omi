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
