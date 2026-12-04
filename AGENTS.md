# Repository guidance

- Treat packages/contracts as the source of truth for cross-process and external payloads. Incompatible changes require a new schema version.
- Keep frontend, backend, local-agent, and IDE/capture adapters independently deployable.
- Route provider-specific behavior through packages/connector-sdk; do not import vendor SDKs into domain modules.
- Keep repository indexing local by default. Never send whole files or repositories to a cloud provider.
- Persist event metadata and its outbox record in the same PostgreSQL transaction. Consumers must be idempotent.
- Derive tenant ownership from authenticated installation records. Never trust tenant identifiers in client payloads.
- Keep recording, screen capture, code upload, and code modification explicit and opt-in.
- Run corepack pnpm typecheck, corepack pnpm test, and corepack pnpm build after implementation changes.
