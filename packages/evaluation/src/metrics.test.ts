import { expect, it } from "vitest";
import type { EngineeringNote } from "@omi/contracts";
import { STARTER_EVALUATION_DATASET } from "./dataset";
import { aggregateMetrics, measureCase } from "./metrics";

it("measures expected-path recall and rejects unsupported change references", () => {
  const item = STARTER_EVALUATION_DATASET[0];
  const note = {
    id: "n",
    requirementId: "r",
    summary: "Update the API.",
    changes: [
      {
        repositoryId: "repo",
        snapshotId: "snapshot",
        filePath: "src/api.ts",
        operation: "modify",
        description: "Adjust request",
        expectedImpact: "Pages data",
        evidenceIds: ["valid"],
        verification: "verified",
      },
      {
        repositoryId: "repo",
        snapshotId: "snapshot",
        filePath: "src/fake.ts",
        operation: "modify",
        description: "invented",
        expectedImpact: "none",
        evidenceIds: ["missing"],
        verification: "verified",
      },
    ],
    evidence: [
      {
        id: "valid",
        repositoryId: "repo",
        snapshotId: "snapshot",
        relativePath: "src/api.ts",
        contentHash: "a".repeat(64),
        symbolId: null,
        symbolName: "loadUsers",
        kind: "symbol",
        startLine: 1,
        endLine: 2,
        confidence: "verified",
        relationship: null,
        snippet: "",
        explanation: "Existing API",
      },
    ],
    unresolvedQuestions: [],
    status: "partially_verified",
    model: null,
    createdAt: new Date().toISOString(),
    schemaVersion: "1.0",
  } as EngineeringNote;
  const metrics = measureCase(item, [note], 100, 30);
  expect(metrics.relevantFileRecall).toBeCloseTo(1 / 3);
  expect(metrics.existingChangeReferenceValidity).toBe(0.5);
  expect(metrics.unsupportedFileReferenceCount).toBe(1);
  expect(aggregateMetrics([metrics]).caseCount).toBe(1);
});
