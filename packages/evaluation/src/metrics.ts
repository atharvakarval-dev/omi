import type { EngineeringNote } from "@omi/contracts";
import type { EvaluationCase } from "./dataset";

export interface CaseMetrics {
  readonly caseId: string;
  readonly expectedFileCount: number;
  readonly retrievedExpectedFileCount: number;
  readonly relevantFileRecall: number;
  readonly existingChangeReferenceValidity: number;
  readonly unsupportedFileReferenceCount: number;
  readonly structuredOutputValid: boolean;
  readonly latencyMs: number;
  readonly clientProcessCpuMs: number;
  readonly status: string;
}

export function measureCase(
  item: EvaluationCase,
  notes: readonly EngineeringNote[],
  latencyMs: number,
  clientProcessCpuMs: number,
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
    structuredOutputValid: notes.every((note) =>
      Boolean(note.id && note.summary && note.createdAt),
    ),
    latencyMs,
    clientProcessCpuMs,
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
    structuredOutputValidity: rows.length
      ? rows.filter((row) => row.structuredOutputValid).length / count
      : 0,
    meanLatencyMs: rows.reduce((sum, row) => sum + row.latencyMs, 0) / count,
    meanClientProcessCpuMs:
      rows.reduce((sum, row) => sum + row.clientProcessCpuMs, 0) / count,
    results: rows,
  };
}
