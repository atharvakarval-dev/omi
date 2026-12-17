import { randomUUID } from "node:crypto";
import {
  OllamaProvider,
  LlamaCppProvider,
  type InferenceProvider,
} from "@omi/ai-providers";
import {
  IntelligenceEngine,
  IntelligenceJobRunner,
  IntelligenceJobStore,
} from "@omi/intelligence-engine";
import {
  profileHardware,
  ResourceScheduler,
  requiredAvailableMemory,
  selectModelForTask,
} from "@omi/model-runtime";
import { LocalArtifactStore } from "@omi/artifact-store";
import {
  TranscriptionEngine,
  WhisperCppProvider,
} from "@omi/transcription-engine";
import { VisualEngine, TesseractCliProvider } from "@omi/visual-engine";
import {
  RepositoryEngine,
  defaultRepositoryDatabasePath,
} from "@omi/repository-engine";
import { mapVisualTextToRepositories } from "./visual-mapping";
import { ContextFusionEngine } from "@omi/context-fusion";
import { PlanExecutionWorker } from "./plan-execution";
import { runPiExploration } from "./pi-exploration";

export function createIntelligenceRuntime(
  databasePath = defaultRepositoryDatabasePath(),
  overrides: {
    provider?: InferenceProvider;
    hardwareProfiler?: typeof profileHardware;
    scheduler?: ResourceScheduler;
  } = {},
) {
  const repositories = new RepositoryEngine({ databasePath });
  const providerId = process.env.OMI_MODEL_PROVIDER ?? "ollama";
  const allowRemote = process.env.OMI_ALLOW_REMOTE_INFERENCE === "true";
  const provider =
    overrides.provider ??
    (providerId === "llama-cpp"
      ? new LlamaCppProvider({
          endpoint: process.env.OMI_LLAMA_CPP_ENDPOINT,
          modelId: process.env.OMI_MODEL_ID,
          allowRemote,
        })
      : new OllamaProvider({
          endpoint: process.env.OMI_OLLAMA_ENDPOINT,
          allowRemote,
          cpuOnly: process.env.OMI_FORCE_CPU === "true",
        }));
  const reserveMb = Number.parseInt(
    process.env.OMI_MEMORY_RESERVE_MB ?? "768",
    10,
  );
  const scheduler =
    overrides.scheduler ??
    new ResourceScheduler({
      maxConcurrency: 1,
      reservedMemoryBytes: Number.isFinite(reserveMb)
        ? Math.max(256, reserveMb) * 1024 * 1024
        : 768 * 1024 * 1024,
    });
  const intelligence = new IntelligenceEngine({
    provider,
    database: repositories.getDatabase(),
    scheduler,
    preferredModelId: process.env.OMI_MODEL_ID,
    hardwareProfiler: overrides.hardwareProfiler,
    explore:
      provider instanceof OllamaProvider && provider.local
        ? async (request, context, signal) => {
            const runSignal = AbortSignal.any([
              signal,
              AbortSignal.timeout(120_000),
            ]);
            const hardware = await (
              overrides.hardwareProfiler ?? profileHardware
            )();
            const models = (await provider.discoverModels(runSignal)).filter(
              (model) => model.local,
            );
            const { selected, reason } = selectModelForTask(
              hardware,
              models,
              "context-resolution",
              process.env.OMI_MODEL_ID,
            );
            if (!selected) throw new Error(reason);
            const contextTokens = Math.min(
              selected.contextTokens,
              models.find((model) => model.id === selected.id)?.contextTokens ??
                4096,
            );
            const estimatedMemoryBytes = requiredAvailableMemory(selected);
            const previous =
              context.previousResponse && "text" in context.previousResponse
                ? [context.previousMessage, context.previousResponse.text]
                    .filter(Boolean)
                    .join("\n")
                : context.previousMessage;
            const scheduled = await scheduler.schedule(
              "pi-" + randomUUID(),
              {
                priority: "interactive",
                estimatedMemoryBytes,
                signal: runSignal,
              },
              async (scheduledSignal) =>
                runPiExploration({
                  database: repositories.getDatabase(),
                  repositoryIds: request.repositoryIds,
                  message: request.message,
                  previous,
                  transcript: context.transcript,
                  allowPlanning: context.allowPlanning,
                  modelId: selected.id,
                  contextTokens,
                  signal: scheduledSignal,
                  onActivity: context.onActivity ?? (() => undefined),
                  generate: (generation) => provider.generateAgent(generation),
                }),
            );
            if (scheduled.state === "deferred")
              throw new Error(
                "Available memory is below the local agent’s inference reserve.",
              );
            return {
              ...scheduled.value,
              modelId: selected.id,
              contextTokens,
              estimatedMemoryBytes,
            };
          }
        : undefined,
  });
  const store = new IntelligenceJobStore(repositories.getDatabase().getDb());
  const jobs = new IntelligenceJobRunner(store, intelligence);
  const executions = new PlanExecutionWorker({
    database: repositories.getDatabase(),
    jobs,
    provider,
    scheduler,
    databasePath,
    preferredModelId: process.env.OMI_MODEL_ID,
    hardwareProfiler: overrides.hardwareProfiler,
  });
  const fusion = new ContextFusionEngine(
    repositories.getDatabase().getDb(),
    repositories.getDatabase(),
  );
  const configuredWhisperMemoryMb = Number(
    process.env.OMI_WHISPER_MEMORY_MB ?? 1536,
  );
  const whisperMemoryMb =
    Number.isSafeInteger(configuredWhisperMemoryMb) &&
    configuredWhisperMemoryMb >= 256 &&
    configuredWhisperMemoryMb <= 65536
      ? configuredWhisperMemoryMb
      : 1536;
  const artifactStore = process.env.OMI_ARTIFACTS_DIRECTORY
    ? new LocalArtifactStore(
        process.env.OMI_ARTIFACTS_DIRECTORY,
        process.env.OMI_ARTIFACTS_DATABASE,
      )
    : undefined;
  const transcription = new TranscriptionEngine(
    repositories.getDatabase().getDb(),
    scheduler,
    new WhisperCppProvider(),
    async (artifactId) => {
      if (!artifactStore)
        throw new Error("Desktop audio artifacts are unavailable.");
      return artifactStore.read(artifactId);
    },
    {
      estimatedMemoryBytes: whisperMemoryMb * 1024 * 1024,
      beforeInference: async (signal) => {
        // Only unload Omi's configured Ollama model. Do not affect unrelated
        // models that another application may be using in the same daemon.
        if (provider.id === "ollama" && process.env.OMI_MODEL_ID)
          await provider.unload(process.env.OMI_MODEL_ID, signal);
      },
    },
  );
  const configuredOcrMemoryMb = Number.parseInt(
    process.env.OMI_OCR_MEMORY_MB ?? "512",
    10,
  );
  const ocrMemoryMb =
    Number.isSafeInteger(configuredOcrMemoryMb) &&
    configuredOcrMemoryMb >= 128 &&
    configuredOcrMemoryMb <= 16_384
      ? configuredOcrMemoryMb
      : 512;
  const configuredOcrPending = Number.parseInt(
    process.env.OMI_OCR_MAX_PENDING ?? "40",
    10,
  );
  const ocrMaxPending =
    Number.isSafeInteger(configuredOcrPending) &&
    configuredOcrPending >= 1 &&
    configuredOcrPending <= 1000
      ? configuredOcrPending
      : 40;
  const visual = new VisualEngine(
    repositories.getDatabase().getDb(),
    scheduler,
    new TesseractCliProvider(),
    (artifactId) => artifactStore?.get(artifactId)?.localPath,
    {
      estimatedMemoryBytes: ocrMemoryMb * 1024 ** 2,
      maxPendingPerSession: ocrMaxPending,
      mapRepositoryText: (evidenceId, text) =>
        mapVisualTextToRepositories(
          repositories.getDatabase(),
          evidenceId,
          text,
        ),
      onSignificant: async (evidence) => {
        const db = repositories.getDatabase().getDb();
        db.exec("BEGIN IMMEDIATE");
        try {
          const rows = db
            .prepare(
              "SELECT event_json FROM timeline_events WHERE session_id=?",
            )
            .all(evidence.sessionId) as { event_json: string }[];
          const hasScreenshotEvent = rows.some((row) => {
            try {
              const event = JSON.parse(row.event_json) as {
                type?: string;
                artifactId?: string;
              };
              return (
                event.type === "screen.screenshot" &&
                event.artifactId === evidence.artifactId
              );
            } catch {
              return false;
            }
          });
          const occurredAt = new Date().toISOString();
          const sequence = Number(
            (
              db
                .prepare(
                  "SELECT COALESCE(MAX(sequence),-1)+1 AS value FROM timeline_events WHERE session_id=?",
                )
                .get(evidence.sessionId) as { value: number }
            ).value,
          );
          const event = {
            schemaVersion: "1.0",
            id: randomUUID(),
            sessionId: evidence.sessionId,
            source: "screen" as const,
            type: hasScreenshotEvent
              ? evidence.processingStatus === "failed"
                ? "visual.ocr.failed"
                : "visual.ocr.completed"
              : "screen.screenshot",
            occurredAt,
            sessionOffsetMs: evidence.sessionOffsetMs,
            sequence,
            artifactId: evidence.artifactId,
            payload: {
              visualEvidence: evidence,
              captureReason: evidence.captureReason,
              significanceScore: evidence.significanceScore,
              imageHash: evidence.imageHash,
              localOnly: true,
            },
          };
          db.prepare(
            "INSERT INTO timeline_events(id,session_id,sequence,event_json) VALUES(?,?,?,?)",
          ).run(event.id, evidence.sessionId, sequence, JSON.stringify(event));
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      deleteCandidateArtifact: async (artifactId) => {
        if (!artifactStore) return;
        const rows = repositories
          .getDatabase()
          .getDb()
          .prepare("SELECT event_json FROM timeline_events")
          .all() as { event_json: string }[];
        const referenced = rows.some((row) => {
          try {
            return (
              (JSON.parse(row.event_json) as { artifactId?: unknown })
                .artifactId === artifactId
            );
          } catch {
            return false;
          }
        });
        if (!referenced) await artifactStore.delete(artifactId);
      },
    },
  );
  return {
    repositories,
    provider,
    intelligence,
    store,
    jobs,
    executions,
    fusion,
    transcription,
    visual,
    artifactStore,
    async close() {
      await executions.close();
      await transcription.close();
      await visual.close();
      await scheduler.dispose();
      artifactStore?.close();
      repositories.close();
    },
  };
}
