import type { EngineeringNote } from "@omi/contracts";
import type { EvaluationCase } from "./dataset";

export interface CaseMetrics {
  readonly caseId: string;
  readonly expectedFileCount: number;
  readonly retrievedExpectedFileCount: number;
  readonly relevantFileRecall: number;
  readonly existingChangeReferenceValidity: number;
  readonly unsupportedFileReferenceCount: number;
  readonly unsupportedClaimCount: number;
  readonly requirementCountAccuracy: number;
  readonly structuredOutputValid: boolean;
  readonly latencyMs: number;
  readonly clientProcessCpuMs: number;
  readonly meanTimeToFirstTokenMs: number | null;
  readonly meanTokensPerSecond: number | null;
  readonly peakInferenceProcessMemoryBytes: number | null;
  readonly inferenceServerCpuPercent: number | null;
  readonly status: string;
}

export function measureCase(
  item: EvaluationCase,
  notes: readonly EngineeringNote[],
  latencyMs: number,
  clientProcessCpuMs: number,
  modelStats: {
    readonly firstTokenMs?: readonly number[];
    readonly tokensPerSecond?: readonly number[];
    readonly peakMemoryBytes?: number | null;
    readonly cpuPercent?: number | null;
  } = {},
): CaseMetrics {
  const references = notes.flatMap((note) => note.evidence);
  const retrieved = new Set(
    references.map((reference) => reference.relativePath),
  );
  const expectedCount = item.expectedFilePaths.length;
  const retrievedCount = item.expectedFilePaths.filter((path) =>
    retrieved.has(path),
  ).length;
  const changes = notes
    .flatMap((note) => note.changes)
    .filter((change) => change.operation !== "create");
  let validChanges = 0;
  let unsupported = 0;
  let unsupportedClaims = 0;
  for (const change of changes) {
    const cited = change.evidenceIds.map((id) =>
      references.find((item) => item.id === id),
    );
    const valid =
      cited.length > 0 &&
      cited.every(
        (ref) =>
          ref &&
          ref.repositoryId === change.repositoryId &&
          ref.snapshotId === change.snapshotId &&
          ref.relativePath === change.filePath,
      );
    if (valid) validChanges++;
    else unsupported++;
    if (
      change.verification === "verified" &&
      (!valid || cited.some((ref) => ref?.confidence !== "verified"))
    )
      unsupportedClaims++;
  }
  return {
    caseId: item.id,
    expectedFileCount: expectedCount,
    retrievedExpectedFileCount: retrievedCount,
    relevantFileRecall: expectedCount ? retrievedCount / expectedCount : 1,
    existingChangeReferenceValidity: changes.length
      ? validChanges / changes.length
      : 1,
    unsupportedFileReferenceCount: unsupported,
    unsupportedClaimCount: unsupportedClaims,
    requirementCountAccuracy:
      notes.length === (item.expectedRequirementCount ?? 1) ? 1 : 0,
    structuredOutputValid: notes.every((note) =>
      Boolean(note.id && note.summary && note.createdAt),
    ),
    latencyMs,
    clientProcessCpuMs,
    meanTimeToFirstTokenMs: average(modelStats.firstTokenMs ?? []),
    meanTokensPerSecond: average(modelStats.tokensPerSecond ?? []),
    peakInferenceProcessMemoryBytes: modelStats.peakMemoryBytes ?? null,
    inferenceServerCpuPercent: modelStats.cpuPercent ?? null,
    status: notes.every((note) => note.status === "verified")
      ? "verified"
      : notes.some((note) => note.status === "insufficient_context")
        ? "insufficient_context"
        : notes.length
          ? "partial"
          : "empty",
  };
}

export function aggregateMetrics(rows: readonly CaseMetrics[]) {
  const count = rows.length || 1;
  return {
    caseCount: rows.length,
    meanRelevantFileRecall:
      rows.reduce((sum, row) => sum + row.relevantFileRecall, 0) / count,
    meanExistingChangeReferenceValidity:
      rows.reduce((sum, row) => sum + row.existingChangeReferenceValidity, 0) /
      count,
    unsupportedFileReferenceCount: rows.reduce(
      (sum, row) => sum + row.unsupportedFileReferenceCount,
      0,
    ),
    unsupportedClaimCount: rows.reduce(
      (sum, row) => sum + row.unsupportedClaimCount,
      0,
    ),
    meanRequirementCountAccuracy:
      rows.reduce((sum, row) => sum + row.requirementCountAccuracy, 0) / count,
    structuredOutputValidity: rows.length
      ? rows.filter((row) => row.structuredOutputValid).length / count
      : 0,
    meanLatencyMs: rows.reduce((sum, row) => sum + row.latencyMs, 0) / count,
    meanClientProcessCpuMs:
      rows.reduce((sum, row) => sum + row.clientProcessCpuMs, 0) / count,
    meanTimeToFirstTokenMs: average(
      rows.flatMap((row) =>
        row.meanTimeToFirstTokenMs === null ? [] : [row.meanTimeToFirstTokenMs],
      ),
    ),
    meanTokensPerSecond: average(
      rows.flatMap((row) =>
        row.meanTokensPerSecond === null ? [] : [row.meanTokensPerSecond],
      ),
    ),
    peakInferenceProcessMemoryBytes:
      Math.max(
        0,
        ...rows.map((row) => row.peakInferenceProcessMemoryBytes ?? 0),
      ) || null,
    meanInferenceServerCpuPercent: average(
      rows.flatMap((row) =>
        row.inferenceServerCpuPercent === null
          ? []
          : [row.inferenceServerCpuPercent],
      ),
    ),
    results: rows,
  };
}

function average(values: readonly number[]): number | null {
  return values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;
}
