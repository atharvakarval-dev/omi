import { OllamaProvider, LlamaCppProvider } from "@omi/ai-providers";
import {
  IntelligenceEngine,
  IntelligenceJobRunner,
  IntelligenceJobStore,
} from "@omi/intelligence-engine";
import { ResourceScheduler } from "@omi/model-runtime";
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
  const concurrency = Number.parseInt(
    process.env.OMI_INFERENCE_CONCURRENCY ?? "1",
    10,
  );
  const reserveMb = Number.parseInt(
    process.env.OMI_MEMORY_RESERVE_MB ?? "768",
    10,
  );
  const scheduler = new ResourceScheduler({
    maxConcurrency: Number.isFinite(concurrency)
      ? Math.max(1, Math.min(2, concurrency))
      : 1,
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
  return {
    repositories,
    provider,
    intelligence,
    store,
    jobs,
    async close() {
      await scheduler.dispose();
      await intelligence.unload().catch(() => undefined);
      repositories.close();
    },
  };
}
