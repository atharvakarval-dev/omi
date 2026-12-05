import { z } from "zod";

export const REPOSITORY_INDEX_SCHEMA_VERSION = "1.0" as const;
export const FRAMEWORK_ADAPTER_API_VERSION = "1.0" as const;

export const RepositoryLanguageSchema = z.enum([
  "typescript",
  "javascript",
  "json",
  "unknown",
]);
export type RepositoryLanguage = z.infer<typeof RepositoryLanguageSchema>;

export const FrameworkSchema = z.enum([
  "typescript",
  "react",
  "nestjs",
  "express",
  "mongoose",
]);
export type Framework = z.infer<typeof FrameworkSchema>;

export const RepositoryIndexStatsSchema = z.object({
  fileCount: z.number().int().nonnegative(),
  symbolCount: z.number().int().nonnegative(),
  dependencyCount: z.number().int().nonnegative(),
  endpointCount: z.number().int().nonnegative(),
  apiCallCount: z.number().int().nonnegative(),
  excludedFileCount: z.number().int().nonnegative(),
  reusedFileVersionCount: z.number().int().nonnegative(),
});
export type RepositoryIndexStats = z.infer<typeof RepositoryIndexStatsSchema>;

export const RepositoryIndexResultSchema = z.object({
  schemaVersion: z.literal(REPOSITORY_INDEX_SCHEMA_VERSION),
  repositoryId: z.string().uuid(),
  snapshotId: z.string().uuid(),
  rootPath: z.string().min(1),
  branch: z.string().max(255).nullable(),
  commitSha: z.string().max(128).nullable(),
  workingTreeHash: z.string().regex(/^[a-f0-9]{64}$/),
  frameworks: z.array(FrameworkSchema),
  stats: RepositoryIndexStatsSchema,
  indexedAt: z.string().datetime({ offset: true }),
  complete: z.literal(true),
});
export type RepositoryIndexResult = z.infer<typeof RepositoryIndexResultSchema>;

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

export const RepositoryRetrievalRequestSchema = z.object({
  schemaVersion: z.literal(REPOSITORY_INDEX_SCHEMA_VERSION),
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

export const RepositoryRetrievalResponseSchema = z.object({
  schemaVersion: z.literal(REPOSITORY_INDEX_SCHEMA_VERSION),
  query: z.string(),
  matches: z.array(RepositoryEvidenceSchema),
});
export type RepositoryRetrievalResponse = z.infer<
  typeof RepositoryRetrievalResponseSchema
>;

export const RepositoryIndexReportSchema = z.object({
  schemaVersion: z.literal(REPOSITORY_INDEX_SCHEMA_VERSION),
  repositoryId: z.string().uuid(),
  snapshotId: z.string().uuid(),
  branch: z.string().max(255),
  commitSha: z.string().max(128),
  workingTreeHash: z.string().regex(/^[a-f0-9]{64}$/),
  frameworks: z.array(FrameworkSchema),
  stats: RepositoryIndexStatsSchema,
  indexedAt: z.string().datetime({ offset: true }),
});
export type RepositoryIndexReport = z.infer<typeof RepositoryIndexReportSchema>;
