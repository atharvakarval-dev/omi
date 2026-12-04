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
