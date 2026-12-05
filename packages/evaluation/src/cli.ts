import { OllamaProvider } from "@omi/ai-providers";
import { IntelligenceEngine } from "@omi/intelligence-engine";
import { RepositoryEngine } from "@omi/repository-engine";
import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { compareModels } from "./runner";
import { MODEL_REGISTRY, requiredAvailableMemory } from "@omi/model-runtime";
import {
  FIXTURE_EVALUATION_DATASET,
  STARTER_EVALUATION_DATASET,
} from "./dataset";

const DEFAULT_MODELS = ["qwen3.5:0.8b", "qwen3.5:2b", "qwen3.5:4b"];

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const modelsArgument = process.argv
    .slice(2)
    .find((item) => item.startsWith("--models="));
  const modelIds = modelsArgument
    ? modelsArgument
        .slice("--models=".length)
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    : DEFAULT_MODELS;
  const dataset = args.has("--full")
    ? FIXTURE_EVALUATION_DATASET
    : STARTER_EVALUATION_DATASET;
  const endpoint = process.env.OMI_OLLAMA_ENDPOINT ?? "http://127.0.0.1:11434";
  const provider = new OllamaProvider({
    endpoint,
    cpuOnly: true,
    timeoutMs: Number(process.env.OMI_BENCH_TIMEOUT_MS ?? 600_000),
  });
  const health = await provider.health();
  if (!health.available)
    throw new Error(
      `Ollama is unavailable at ${endpoint}: ${health.detail ?? "no response"}`,
    );
  const installed = await provider.discoverModels();
  const missing = modelIds.filter(
    (id) => !installed.some((model) => model.id === id),
  );
  if (missing.length)
    throw new Error(
      `Requested models are not installed: ${missing.join(", ")}. No model downloads are performed.`,
    );
  const { freemem, totalmem } = await import("node:os");
  const reserveBytes = 512 * 1024 ** 2;
  const blocked = modelIds.flatMap((id) => {
    const candidate = MODEL_REGISTRY.find((item) => item.id === id);
    if (!candidate) return [`${id}: no local scheduling profile exists`];
    const required = requiredAvailableMemory(candidate) + reserveBytes;
    return totalmem() < candidate.minimumSystemMemoryBytes ||
      freemem() < required
      ? [
          `${id}: needs about ${Math.ceil(required / 1024 ** 3)} GB free for CPU-only inference`,
        ]
      : [];
  });
  if (blocked.length)
    throw new Error(
      `Benchmark not started because the current machine is below its safe memory budget (${(freemem() / 1024 ** 3).toFixed(1)} GB free): ${blocked.join("; ")}. Close memory-heavy applications and retry. No models were loaded or downloaded.`,
    );

  const tempRoot = await mkdtemp(join(tmpdir(), "omi-model-eval-"));
  const databasePath = join(tempRoot, "repositories.sqlite");
  const engine = new RepositoryEngine({ databasePath });
  try {
    const fixtures = resolve(
      __dirname,
      "../../repository-engine/test/fixtures",
    );
    const repositoryIdsByAlias: Record<string, string> = {};
    for (const alias of [
      "react-app",
      "nestjs-app",
      "express-app",
      "mongoose-app",
    ]) {
      const target = join(tempRoot, "fixtures", alias);
      await cp(join(fixtures, alias), target, {
        recursive: true,
        filter: (source) =>
          !source.split(sep).includes(".omi") &&
          !source.split(sep).includes(".git"),
      });
      const index = await engine.indexRepository(target);
      repositoryIdsByAlias[alias] = index.repositoryId;
    }
    const hardware = {
      platform: process.platform,
      architecture: process.arch,
      logicalCores: (await import("node:os")).availableParallelism(),
      totalMemoryBytes: totalmem(),
      availableMemoryBytes: freemem(),
    };
    console.info(
      JSON.stringify({
        event: "benchmark-start",
        models: modelIds,
        cases: dataset.length,
        inference: "CPU-only (num_gpu=0)",
        hardware,
        provider: endpoint,
      }),
    );
    const result = await compareModels({
      modelIds,
      dataset,
      repositoryMap: { repositoryIdsByAlias },
      engineFactory: (modelId) =>
        new IntelligenceEngine({
          provider: new OllamaProvider({
            endpoint,
            cpuOnly: true,
            timeoutMs: Number(process.env.OMI_BENCH_TIMEOUT_MS ?? 600_000),
          }),
          database: engine.getDatabase(),
          preferredModelId: modelId,
        }),
      onProgress: (modelId, caseId) =>
        console.info(
          JSON.stringify({ event: "case-complete", modelId, caseId }),
        ),
    });
    const outputDirectory = resolve(
      process.env.OMI_BENCH_OUTPUT_DIR ?? "benchmarks",
    );
    await mkdir(outputDirectory, { recursive: true });
    const outputPath = join(
      outputDirectory,
      `qwen-cpu-${new Date().toISOString().replaceAll(":", "-")}.json`,
    );
    await writeFile(
      outputPath,
      JSON.stringify(
        {
          ...result,
          provider: "ollama",
          endpoint,
          cpuOnly: true,
          hardware,
          modelIds,
        },
        null,
        2,
      ) + "\n",
      { flag: "wx" },
    );
    console.info(
      JSON.stringify(
        {
          event: "benchmark-complete",
          outputPath,
          comparison: result.comparison,
        },
        null,
        2,
      ),
    );
  } finally {
    engine.close();
    await rm(tempRoot, { recursive: true, force: true });
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Benchmark failed.");
  process.exitCode = 1;
});
