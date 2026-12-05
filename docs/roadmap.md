# Build sequence

1. Local runtime and repository discovery: agent, SQLite FTS, git discovery, VS Code snapshots, and offline event buffer.
2. Repository intelligence: AST/symbol indexing, import graph, frontend-to-backend links, and evidence retrieval.
3. Local intelligence v1: evidence-grounded discussion analysis using installed local models and deterministic validation. Benchmark model candidates on supported hardware and expand the manually reviewed evaluation corpus before making quality recommendations.
4. Desktop capture foundation: Electron lifecycle, local session timeline, explicit one-time screenshots, local content-addressed artifacts, and VS Code analysis commands. Audio recording, transcription, and continuous capture remain future work.
5. Processing: independent transcription, vision, repository, embedding, and reasoning workers behind provider interfaces.
6. Engineering memory: meeting timeline, evidence-backed change proposals, action items, search, and exports.
7. Operations: identity provider, object storage, deployment environments, observability, retention, quotas, and runbooks.

This initial foundation establishes shared contracts, connector interfaces, and separate frontend/backend applications. Cloud credentials and external providers are configured only after their owners and policies are selected.
