import { z } from "zod";

export const INTELLIGENCE_SCHEMA_VERSION = "1.0" as const;
export const IntelligenceConfidenceSchema = z.enum([
  "verified",
  "inferred",
  "unverified",
]);
export const IntelligenceNoteStatusSchema = z.enum([
  "verified",
  "partially_verified",
  "insufficient_context",
  "model_unavailable",
]);
export const IntelligenceJobStateSchema = z.enum([
  "queued",
  "running",
  "deferred",
  "completed",
  "failed",
  "cancelled",
]);
export type IntelligenceJobState = z.infer<typeof IntelligenceJobStateSchema>;

export const DiscussionAnalysisRequestSchema = z.object({
  schemaVersion: z.literal(INTELLIGENCE_SCHEMA_VERSION),
  discussion: z.string().trim().min(1).max(30_000),
  repositoryIds: z.array(z.string().uuid()).min(1).max(20),
  snapshotIds: z.record(z.string().uuid(), z.string().uuid()).optional(),
  maxContextTokens: z.number().int().min(512).max(8000).default(4000),
});
export type DiscussionAnalysisRequest = z.infer<
  typeof DiscussionAnalysisRequestSchema
>;

export const EngineeringRequirementSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().min(1).max(2000),
  searchTerms: z.array(z.string().trim().min(1).max(100)).max(12),
});
export type EngineeringRequirement = z.infer<
  typeof EngineeringRequirementSchema
>;

export const EvidenceReferenceSchema = z.object({
  id: z.string().min(1).max(100),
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
  relationship: z.string().max(128).nullable(),
  snippet: z.string().max(6000),
  explanation: z.string().max(1000),
});
export type EvidenceReference = z.infer<typeof EvidenceReferenceSchema>;

export const EvidencePackageSchema = z.object({
  schemaVersion: z.literal(INTELLIGENCE_SCHEMA_VERSION),
  requirement: EngineeringRequirementSchema,
  references: z.array(EvidenceReferenceSchema).max(100),
  estimatedTokens: z.number().int().nonnegative(),
  tokenBudget: z.number().int().positive(),
  truncated: z.boolean(),
});
export type EvidencePackage = z.infer<typeof EvidencePackageSchema>;

export const ProposedChangeSchema = z.object({
  repositoryId: z.string().uuid(),
  snapshotId: z.string().uuid(),
  filePath: z.string().min(1).max(2048),
  symbolId: z.string().uuid().optional(),
  operation: z.enum(["modify", "create", "delete", "investigate"]),
  description: z.string().trim().min(1).max(1500),
  expectedImpact: z.string().trim().min(1).max(1000),
  evidenceIds: z.array(z.string().min(1).max(100)).max(20),
  verification: IntelligenceConfidenceSchema,
});
export type ProposedChange = z.infer<typeof ProposedChangeSchema>;

export const ModelExecutionMetadataSchema = z.object({
  providerId: z.string().max(100),
  modelId: z.string().max(200),
  durationMs: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  firstTokenMs: z.number().int().nonnegative().optional(),
  tokensPerSecond: z.number().nonnegative().optional(),
  local: z.boolean(),
});
export type ModelExecutionMetadata = z.infer<
  typeof ModelExecutionMetadataSchema
>;

export const EngineeringNoteSchema = z.object({
  schemaVersion: z.literal(INTELLIGENCE_SCHEMA_VERSION),
  id: z.string().uuid(),
  requirementId: z.string().min(1).max(80),
  summary: z.string().trim().min(1).max(1000),
  changes: z.array(ProposedChangeSchema).max(50),
  evidence: z.array(EvidenceReferenceSchema).max(100),
  unresolvedQuestions: z.array(z.string().max(500)).max(20),
  status: IntelligenceNoteStatusSchema,
  model: ModelExecutionMetadataSchema.nullable(),
  createdAt: z.string().datetime({ offset: true }),
});
export type EngineeringNote = z.infer<typeof EngineeringNoteSchema>;

export const EngineeringNotesPageSchema = z.object({
  schemaVersion: z.literal(INTELLIGENCE_SCHEMA_VERSION),
  notes: z.array(EngineeringNoteSchema).max(20),
  nextOffset: z.number().int().positive().nullable(),
});
export type EngineeringNotesPage = z.infer<typeof EngineeringNotesPageSchema>;

export const IntelligenceJobSchema = z.object({
  schemaVersion: z.literal(INTELLIGENCE_SCHEMA_VERSION),
  id: z.string().uuid(),
  state: IntelligenceJobStateSchema,
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  error: z.string().max(1000).nullable(),
  notes: z.array(EngineeringNoteSchema).max(20),
});
export type IntelligenceJob = z.infer<typeof IntelligenceJobSchema>;

export const RequirementExtractionSchema = z.object({
  requirements: z.array(EngineeringRequirementSchema).min(1).max(20),
});
export const ImpactProposalSchema = z.object({
  summary: z.string().trim().min(1).max(1000),
  changes: z.array(ProposedChangeSchema).max(50),
  unresolvedQuestions: z.array(z.string().max(500)).max(20),
});
