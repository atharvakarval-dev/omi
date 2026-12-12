# Build sequence

1. Local runtime and repository discovery: agent, SQLite FTS, git discovery, VS Code snapshots, and offline event buffer.
2. Repository intelligence: AST/symbol indexing, import graph, frontend-to-backend links, and evidence retrieval.
3. Local intelligence v1: evidence-grounded discussion analysis using installed local models and deterministic validation. Benchmark model candidates on supported hardware and expand the manually reviewed evaluation corpus before making quality recommendations.
4. Desktop capture foundation: Electron lifecycle, local session timeline, explicit one-time screenshots, local content-addressed artifacts, and VS Code analysis commands.
5. Local audio and transcription: separate consented microphone/system-output capture, bounded artifacts, durable whisper.cpp jobs, and editable timestamped transcripts.
6. Audio hardening and intelligent screen capture: AudioWorklet processing with bounded transfer/backpressure and gap events; opt-in selected-source screen sampling; deterministic significance scoring, local OCR, resource-scheduled jobs, timeline evidence and inferred repository retrieval.
7. Engineering memory: meeting timeline, evidence-backed change proposals, action items, search, exports, and fusion of transcript, screenshots, IDE activity and repository snapshots.
8. Operations: identity provider, object storage, deployment environments, observability, retention, quotas, and runbooks.

Milestone 6 is implemented as a local prototype. It still needs validation on real microphone/loopback devices, with the packaged Tesseract runtime and language data, and on Windows ARM64. The significance weights are initial heuristics, not calibrated against representative meeting recordings. Repository matches are evidence candidates and must remain labeled inferred until the actual relationship can be statically verified.

The desktop workspace includes grouped, collapsible navigation, a local engineering notes library, and a repository explorer with lazy directories, file and symbol search, indexed and Git status indicators, diff inspection, and VS Code opening.

The local agent's `propose` command connects completed engineering notes to the Omi-owned harness and the local Ollama chat adapter. The loop can inspect bounded, verified excerpts and return a proposal for review. Desktop execution controls, isolated write and verification tools, durable execution, remote approvals, WhatsApp and installer lifecycle validation remain open. See the [execution workspace plan](execution-workspace-plan.md).

This initial foundation establishes shared contracts, connector interfaces, and separate frontend/backend applications. Cloud credentials and external providers are configured only after their owners and policies are selected.
