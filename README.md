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
- packages/ai-providers: provider-neutral structured generation with local Ollama, llama.cpp, and mock adapters.
- packages/model-runtime: hardware profiling, installed-model selection, and bounded inference scheduling.
- packages/intelligence-engine: evidence-grounded requirements, impact proposals, validation, and local job persistence.
- packages/evaluation: starter dataset and model comparison metrics; the initial dataset is not large enough for quality claims.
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

## Local Intelligence v1

The Intelligence screen and local-agent CLI can turn a technical discussion into requirements, retrieve bounded code evidence from selected local repositories, and propose file-level changes with paths, symbols, line ranges, repository IDs, and snapshot IDs. A deterministic validator rejects file references that do not match retrieved evidence. The system labels unresolved or inferred proposals; it does not edit source files.

Start the local API with `corepack pnpm --filter @omi/local-agent build` followed by `corepack pnpm --filter @omi/local-agent start -- serve`. It binds to `127.0.0.1`, prints a random bearer token once, and stores it with the local index data. Paste that token and the selected local repository IDs into the Intelligence screen. Keep the token private. The browser origin allowlist defaults to Vite's localhost ports and can be changed with `OMI_FRONTEND_ORIGINS`.

Omi never downloads model files. Install and start Ollama or a llama.cpp server yourself, then configure `OMI_MODEL_PROVIDER=ollama` (default) or `OMI_MODEL_PROVIDER=llama-cpp`; optional variables are `OMI_OLLAMA_ENDPOINT`, `OMI_LLAMA_CPP_ENDPOINT`, and `OMI_MODEL_ID`. Provider endpoints are loopback-only unless `OMI_ALLOW_REMOTE_INFERENCE=true`; remote endpoints must use HTTPS. Remote inference sends selected discussion text and retrieved source snippets to that endpoint, so keep the opt-in disabled for local-only work. Without an installed compatible model, indexing, retrieval, and evidence-only notes remain available.

The model registry includes Qwen3.5 0.8B, 2B, 4B, and 9B candidates. Weight sizes and RAM thresholds are rough scheduling estimates, not measured runtime guarantees; actual memory and quality vary by quantization, context, provider, and device. The evaluation package currently has five starter cases. Add manually adjudicated cases and run on target CPUs before recommending a model or making latency/quality claims. There is no audio, screenshot, embedding, cloud repository indexing, or autonomous code modification in this milestone.

Repository indexing reports use the installation-authenticated `/api/v1/repositories/:id/snapshots` endpoint. The API stores tenant-scoped snapshot metadata and exposes `/api/v1/repositories/:id/snapshots/latest`; it never receives source text. Apply the added migration with the regular `db:migrate` command.

## Development checks

- corepack pnpm typecheck
- corepack pnpm test
- corepack pnpm build

See docs/architecture.md and docs/roadmap.md for system boundaries and the remaining product phases.
