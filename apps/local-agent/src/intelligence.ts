import { OllamaProvider, LlamaCppProvider } from "@omi/ai-providers";
import {
  IntelligenceEngine,
  IntelligenceJobRunner,
  IntelligenceJobStore,
} from "@omi/intelligence-engine";
import { ResourceScheduler } from "@omi/model-runtime";
import { LocalArtifactStore } from "@omi/artifact-store";
import {
  TranscriptionEngine,
  WhisperCppProvider,
} from "@omi/transcription-engine";
import {
  RepositoryEngine,
  defaultRepositoryDatabasePath,
} from "@omi/repository-engine";

export function createIntelligenceRuntime(
  databasePath = defaultRepositoryDatabasePath(),
) {
  const repositories = new RepositoryEngine({ databasePath });
  const providerId = process.env.OMI_MODEL_PROVIDER ?? "ollama";
  const allowRemote = process.env.OMI_ALLOW_REMOTE_INFERENCE === "true";
  const provider =
    providerId === "llama-cpp"
      ? new LlamaCppProvider({
          endpoint: process.env.OMI_LLAMA_CPP_ENDPOINT,
          modelId: process.env.OMI_MODEL_ID,
          allowRemote,
        })
      : new OllamaProvider({
          endpoint: process.env.OMI_OLLAMA_ENDPOINT,
          allowRemote,
          cpuOnly: process.env.OMI_FORCE_CPU === "true",
        });
  const reserveMb = Number.parseInt(
    process.env.OMI_MEMORY_RESERVE_MB ?? "768",
    10,
  );
  const scheduler = new ResourceScheduler({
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
  });
  const store = new IntelligenceJobStore(repositories.getDatabase().getDb());
  const jobs = new IntelligenceJobRunner(store, intelligence);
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
        if (providerId !== "ollama" || allowRemote) return;
        const installed = await provider.discoverModels(signal);
        for (const model of installed)
          if (/^qwen3\.5:/i.test(model.id))
            await intelligence.unload(model.id, signal);
      },
    },
  );
  return {
    repositories,
    provider,
    intelligence,
    store,
    jobs,
    transcription,
    artifactStore,
    async close() {
      await transcription.close();
      await scheduler.dispose();
      await intelligence.unload().catch(() => undefined);
      artifactStore?.close();
      repositories.close();
    },
  };
}
