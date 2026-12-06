import { z } from "zod";

export const CONTEXT_FUSION_SCHEMA_VERSION = "1.0" as const;

export const ContextReferenceStatusSchema = z.enum([
  "resolved",
  "ambiguous",
  "unresolved",
]);
export const ContextEvidenceSourceSchema = z.enum([
  "transcript",
  "screenshot",
  "ide",
  "repository",
  "bookmark",
  "timeline",
]);
export const ContextRelationshipTypeSchema = z.enum([
  "temporal_candidate",
  "mentions_file",
  "mentions_symbol",
  "shows_ui",
  "depends_on",
  "calls_endpoint",
  "implements_endpoint",
  "same_discussion",
  "supersedes",
  "conflicts_with",
]);
export const DiscussionSegmentSchema = z.object({
  id: z.string().uuid(),
  startOffsetMs: z.number().int().nonnegative(),
  endOffsetMs: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(160),
  summary: z.string().max(1000),
  transcript: z.string().max(30_000),
  transcriptSegmentIds: z.array(z.string().uuid()).max(500),
  transcriptRevisionIds: z.array(z.string().uuid()).max(1000),
  technical: z.boolean(),
  manuallyEdited: z.boolean().default(false),
});
export type DiscussionSegment = z.infer<typeof DiscussionSegmentSchema>;

export const ContextReferenceSchema = z.object({
  id: z.string().min(1).max(128),
  text: z.string().trim().min(1).max(500),
  status: ContextReferenceStatusSchema,
  candidates: z
    .array(
      z.object({
        repositoryId: z.string().uuid().optional(),
        snapshotId: z.string().uuid().optional(),
        relativePath: z.string().max(2048).optional(),
        symbolId: z.string().uuid().optional(),
        symbolName: z.string().max(512).optional(),
        endpoint: z.string().max(512).optional(),
        confidence: z.enum(["verified", "inferred"]),
        evidenceIds: z.array(z.string().max(128)).max(20),
      }),
    )
    .max(20),
});
export type ContextReference = z.infer<typeof ContextReferenceSchema>;

export const ContextEvidenceSchema = z.object({
  id: z.string().min(1).max(128),
  source: ContextEvidenceSourceSchema,
  sourceId: z.string().min(1).max(128),
  sessionOffsetMs: z.number().int().nonnegative(),
  endOffsetMs: z.number().int().nonnegative().optional(),
  relationship: ContextRelationshipTypeSchema,
  confidence: z.enum(["verified", "inferred", "candidate"]),
  relevance: z.number().min(0).max(1),
  excerpt: z.string().max(2000).optional(),
  repositoryId: z.string().uuid().optional(),
  snapshotId: z.string().uuid().optional(),
  relativePath: z.string().max(2048).optional(),
  symbolId: z.string().uuid().optional(),
  symbolName: z.string().max(512).optional(),
  artifactId: z.string().uuid().optional(),
  transcriptSegmentId: z.string().uuid().optional(),
  transcriptRevisionId: z.string().uuid().optional(),
});
export type ContextEvidence = z.infer<typeof ContextEvidenceSchema>;

export const ContextRelationshipSchema = z.object({
  id: z.string().min(1).max(128),
  fromId: z.string().min(1).max(128),
  toId: z.string().min(1).max(128),
  type: ContextRelationshipTypeSchema,
  confidence: z.enum(["verified", "inferred", "candidate"]),
  evidenceIds: z.array(z.string().max(128)).max(50),
  note: z.string().max(500).optional(),
});
export type ContextRelationship = z.infer<typeof ContextRelationshipSchema>;

export const EvidenceConflictSchema = z.object({
  id: z.string().min(1).max(128),
  kind: z.enum(["conflict", "superseded"]),
  description: z.string().trim().min(1).max(1000),
  evidenceIds: z.array(z.string().max(128)).min(2).max(20),
  resolved: z.boolean().default(false),
});
export type EvidenceConflict = z.infer<typeof EvidenceConflictSchema>;

export const ContextGapSchema = z.object({
  startOffsetMs: z.number().int().nonnegative(),
  endOffsetMs: z.number().int().nonnegative(),
  source: z.enum(["audio", "screen"]),
  reason: z.enum(["paused", "discontinuity", "source_unavailable"]),
});
export type ContextGap = z.infer<typeof ContextGapSchema>;

export const EngineeringContextPackageSchema = z.object({
  schemaVersion: z.literal(CONTEXT_FUSION_SCHEMA_VERSION),
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  revision: z.number().int().positive(),
  sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(["ready", "stale", "incomplete"]),
  segments: z.array(DiscussionSegmentSchema).max(500),
  references: z.array(ContextReferenceSchema).max(2000),
  evidence: z.array(ContextEvidenceSchema).max(5000),
  relationships: z.array(ContextRelationshipSchema).max(5000),
  conflicts: z.array(EvidenceConflictSchema).max(500),
  gaps: z.array(ContextGapSchema).max(500),
  unresolved: z.array(z.string().max(500)).max(500),
  estimatedTokens: z.number().int().nonnegative(),
  tokenBudget: z.number().int().positive(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type EngineeringContextPackage = z.infer<
  typeof EngineeringContextPackageSchema
>;

export const ContextFusionJobStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export const ContextFusionJobSchema = z.object({
  schemaVersion: z.literal(CONTEXT_FUSION_SCHEMA_VERSION),
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  status: ContextFusionJobStatusSchema,
  packageId: z.string().uuid().optional(),
  error: z.string().max(1000).optional(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type ContextFusionJob = z.infer<typeof ContextFusionJobSchema>;

export const ContextFusionRequestSchema = z.object({
  schemaVersion: z.literal(CONTEXT_FUSION_SCHEMA_VERSION),
  sessionId: z.string().uuid(),
  tokenBudget: z.number().int().min(512).max(8000).default(4000),
});
export type ContextFusionRequest = z.infer<typeof ContextFusionRequestSchema>;
