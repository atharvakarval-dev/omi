import { cpuUsage } from "node:process";
import type { DiscussionAnalysisRequest } from "@omi/contracts";
import type { IntelligenceEngine } from "@omi/intelligence-engine";
import { aggregateMetrics, measureCase } from "./metrics";
import type { EvaluationCase } from "./dataset";
import { measureInferenceResources } from "./process-monitor";

export interface EvaluationRepositoryMap {
  readonly repositoryIdsByAlias: Readonly<Record<string, string>>;
}
export interface EvaluationRunOptions {
  readonly engineFactory: (
    modelId: string,
  ) => Promise<IntelligenceEngine> | IntelligenceEngine;
  readonly modelIds: readonly string[];
  readonly repositoryMap: EvaluationRepositoryMap;
  readonly dataset: readonly EvaluationCase[];
  readonly onProgress?: (modelId: string, caseId: string) => void;
}

/** Runs identical cases serially for each candidate and returns measurements; it does not download models. */
export async function compareModels(options: EvaluationRunOptions) {
  const comparison: Record<string, ReturnType<typeof aggregateMetrics>> = {};
  for (const modelId of options.modelIds) {
    const engine = await options.engineFactory(modelId);
    const rows = [];
    try {
      for (const item of options.dataset) {
        const repositoryIds = item.repositoryAliases
          .map((alias) => options.repositoryMap.repositoryIdsByAlias[alias])
          .filter((id): id is string => Boolean(id));
        if (!repositoryIds.length)
          throw new Error(
            `Evaluation case ${item.id} has no registered fixture repositories.`,
          );
        const request: DiscussionAnalysisRequest = {
          schemaVersion: "1.0",
          discussion: item.discussion,
          repositoryIds,
          maxContextTokens: 4000,
        };
        const before = cpuUsage();
        const started = performance.now();
        const measured = await measureInferenceResources(() =>
          engine.analyze(request),
        );
        const result = measured.value;
        if (result.selectedModelId !== modelId || !result.generations.length) {
          throw new Error(
            `Evaluation case ${item.id} did not run ${modelId}; the runtime selected ${result.selectedModelId ?? "no model"} and returned ${result.generations.length} model generations. Refusing to record fallback or evidence-only output as an inference benchmark.`,
          );
        }
        const latencyMs = performance.now() - started;
        const cpu = cpuUsage(before);
        rows.push(
          measureCase(
            item,
            result.notes,
            Math.round(latencyMs),
            Math.round((cpu.user + cpu.system) / 1000),
            {
              firstTokenMs: result.generations.flatMap((item) =>
                item.firstTokenMs === undefined ? [] : [item.firstTokenMs],
              ),
              tokensPerSecond: result.generations.flatMap((item) =>
                item.tokensPerSecond === undefined
                  ? []
                  : [item.tokensPerSecond],
              ),
              peakMemoryBytes: measured.resources.peakProcessMemoryBytes,
              cpuPercent: measured.resources.serverCpuPercent,
            },
          ),
        );
        options.onProgress?.(modelId, item.id);
      }
    } finally {
      await engine.unload(modelId).catch(() => undefined);
    }
    comparison[modelId] = aggregateMetrics(rows);
  }
  return {
    schemaVersion: "1.0",
    createdAt: new Date().toISOString(),
    datasetCaseIds: options.dataset.map((item) => item.id),
    comparison,
  };
}
