# Omi

Omi is a local-first engineering memory product. This pnpm/Turborepo monorepo separates the web experience, API, local repository agent, VS Code adapter, versioned contracts, and provider-neutral connector interfaces.

## Workspace layout

- apps/frontend: React web experience.
- apps/backend: NestJS API, tenant-scoped event ledger, and transactional outbox.
- apps/local-agent: local repository indexing, API registration, and retrieval CLI.
- apps/vscode-extension: repository indexing/search and opt-in active-file context capture.
- packages/contracts: canonical versioned events, repository indexing, retrieval, and readiness schemas.
- packages/repository-engine: local AST/framework analysis, dependency graph, and SQLite/FTS5 persistence.
- packages/context-engine: snapshot-aware exact, symbol, endpoint, dependency, and lexical retrieval.
- packages/connector-sdk: IDE, repository, capture, AI, and output interfaces.
- infrastructure/docker: local PostgreSQL/pgvector and Redis services.
- docs: architecture and phased delivery plan.

## Requirements

Node.js 24 or newer (below 27), Corepack with pnpm 12, Git, VS Code, and Docker Desktop.

## Local setup

1. Copy .env.example to .env and review the local-only credentials.
2. Run corepack pnpm install.
3. Start infrastructure with corepack pnpm infra:up.
4. Apply the database schema with corepack pnpm --filter @omi/backend db:migrate.
5. Provision the first workspace and installation with corepack pnpm --filter @omi/backend installation:create -- "Personal" "Default workspace" "VS Code". Save the one-time token and workspace ID printed by the command.
6. Start the API and web app with corepack pnpm dev. The web app runs at http://127.0.0.1:5173, the API at http://127.0.0.1:4000, and development API docs at http://127.0.0.1:4000/api/docs.
7. Open the repository in VS Code, open apps/vscode-extension, and press F5 to start an Extension Development Host. Run Omi: Configure Connection, then Omi: Index and Connect Repository, then Omi: Start Meeting Context.

The local agent maintains a local SQLite index at `%USERPROFILE%/.omi/repository-index.sqlite` (override with `OMI_DATA_DIR`). `.omi/index.json` in each repository remains a small path/hash inventory for compatibility. Source files and the FTS index stay on the machine; authenticated snapshot reports contain only counts, framework names, branch/commit identifiers, and hashes. The scanner honors nested `.gitignore` and `.ignore` files, skips dependency/generated/binary/secret files and symlinks, and enforces local repository roots. During an explicitly started meeting context, the VS Code extension sends relative active-file paths and dirty state. Selection text, audio, and screenshots are not captured in this milestone.

For CLI indexing and local retrieval, run `corepack pnpm --filter @omi/local-agent build`, then `corepack pnpm --filter @omi/local-agent start -- index <repository-path>`. Search with `corepack pnpm --filter @omi/local-agent start -- search <repository-id> "GET /api/users"`; pass a local or server-issued repository ID. To register metadata with the API, set `OMI_API_URL` and `OMI_INSTALLATION_TOKEN` in that process environment. In VS Code, run **Omi: Search Repository Context** to search local evidence and open its file/line.

Repository indexing reports use the installation-authenticated `/api/v1/repositories/:id/snapshots` endpoint. The API stores tenant-scoped snapshot metadata and exposes `/api/v1/repositories/:id/snapshots/latest`; it never receives source text. Apply the added migration with the regular `db:migrate` command.

## Development checks

- corepack pnpm typecheck
- corepack pnpm test
- corepack pnpm build

See docs/architecture.md and docs/roadmap.md for system boundaries and the remaining product phases.
