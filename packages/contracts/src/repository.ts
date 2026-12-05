import { z } from "zod";

export const RepositoryIndexSchemaVersion = "1.0" as const;
export const RepositoryIndexStateSchema = z.enum([
  "idle",
  "indexing",
  "ready",
  "failed",
]);
export const RepositoryIndexStatisticsSchema = z.object({
  fileCount: z.number().int().nonnegative(),
  symbolCount: z.number().int().nonnegative(),
  dependencyCount: z.number().int().nonnegative(),
  endpointCount: z.number().int().nonnegative(),
  apiCallCount: z.number().int().nonnegative(),
  excludedFileCount: z.number().int().nonnegative(),
  reusedFileVersionCount: z.number().int().nonnegative(),
});

export const RepositoryIndexStatusSchema = z.object({
  schemaVersion: z.literal(RepositoryIndexSchemaVersion),
  repositoryId: z.string().uuid(),
  state: RepositoryIndexStateSchema,
  snapshotId: z.string().uuid().nullable(),
  branch: z.string().max(255).nullable(),
  commitSha: z.string().max(128).nullable(),
  workingTreeHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  frameworks: z.array(
    z.enum(["typescript", "react", "nestjs", "express", "mongoose"]),
  ),
  stats: RepositoryIndexStatisticsSchema,
  startedAt: z.string().datetime({ offset: true }).nullable(),
  indexedAt: z.string().datetime({ offset: true }).nullable(),
});
export type RepositoryIndexStatus = z.infer<typeof RepositoryIndexStatusSchema>;

export const RepositoryIndexReportSchema = z.object({
  schemaVersion: z.literal(RepositoryIndexSchemaVersion),
  repositoryId: z.string().uuid(),
  snapshotId: z.string().uuid(),
  branch: z.string().max(255),
  commitSha: z.string().max(128),
  workingTreeHash: z.string().regex(/^[a-f0-9]{64}$/),
  frameworks: z.array(
    z.enum(["typescript", "react", "nestjs", "express", "mongoose"]),
  ),
  stats: RepositoryIndexStatisticsSchema,
  indexedAt: z.string().datetime({ offset: true }),
});
export type RepositoryIndexReport = z.infer<typeof RepositoryIndexReportSchema>;

export const RepositoryRetrievalRequestSchema = z.object({
  schemaVersion: z.literal(RepositoryIndexSchemaVersion),
  query: z.string().trim().min(1).max(1000),
  repositoryIds: z.array(z.string().uuid()).min(1).max(50),
  snapshotId: z.string().uuid().optional(),
  kinds: z
    .array(z.enum(["file", "symbol", "endpoint", "api-call", "relationship"]))
    .optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
export type RepositoryRetrievalRequest = z.infer<
  typeof RepositoryRetrievalRequestSchema
>;

export const RepositoryEvidenceSchema = z.object({
  repositoryId: z.string().uuid(),
  snapshotId: z.string().uuid(),
  relativePath: z.string().min(1).max(2048),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  symbolId: z.string().uuid().nullable(),
  symbolName: z.string().max(512).nullable(),
  kind: z.enum(["file", "symbol", "endpoint", "api-call", "relationship"]),
  startLine: z.number().int().positive().nullable(),
  endLine: z.number().int().positive().nullable(),
  confidence: z.enum(["verified", "inferred"]),
  relation: z.string().max(128).nullable(),
  score: z.number().finite(),
  evidence: z.string().max(1000),
});
export type RepositoryEvidence = z.infer<typeof RepositoryEvidenceSchema>;

export const RepositoryRetrievalResponseSchema = z.object({
  schemaVersion: z.literal(RepositoryIndexSchemaVersion),
  query: z.string(),
  matches: z.array(RepositoryEvidenceSchema),
});
export type RepositoryRetrievalResponse = z.infer<
  typeof RepositoryRetrievalResponseSchema
>;
