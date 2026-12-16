import { z } from "zod";
import { PatchReviewPlanSchema } from "./patch-review";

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

export const AssistantIntentSchema = z.enum([
  "CONVERSATION",
  "GENERAL_QUESTION",
  "PROJECT_OVERVIEW",
  "REPOSITORY_QA",
  "CODE_EXPLANATION",
  "CODE_SEARCH",
  "DEBUGGING",
  "CODE_REVIEW",
  "SECURITY_AUDIT",
  "ARCHITECTURE_ANALYSIS",
  "IMPLEMENTATION_PLANNING",
  "CODE_MODIFICATION",
  "COMMAND_EXECUTION",
  "MEETING_SUMMARY",
  "MEETING_QUESTION",
  "MEETING_ACTION_EXTRACTION",
  "MULTI_STEP_AGENT_TASK",
]);
export type AssistantIntent = z.infer<typeof AssistantIntentSchema>;

export const AssistantRequestSchema = z
  .object({
    schemaVersion: z.literal("2.0"),
    message: z.string().trim().min(1).max(30_000),
    repositoryIds: z.array(z.string().uuid()).max(20).default([]),
    previousJobId: z.string().uuid().optional(),
    meetingSessionId: z.string().uuid().optional(),
    approvedPatch: z
      .object({
        plan: PatchReviewPlanSchema,
        digest: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .strict()
      .optional(),
  })
  .strict();
export type AssistantRequest = z.infer<typeof AssistantRequestSchema>;
export const AssistantPatchPreviewRequestSchema = z
  .object({
    schemaVersion: z.literal("2.0"),
    repositoryId: z.string().uuid(),
    plan: PatchReviewPlanSchema,
  })
  .strict();
export const AssistantPatchPreviewSchema =
  AssistantPatchPreviewRequestSchema.extend({
    digest: z.string().regex(/^[0-9a-f]{64}$/),
  });

const assistantText = z.string().trim().min(1).max(8000);
const assistantEvidence = z.array(EvidenceReferenceSchema).max(30);
const assistantGrounding = {
  text: assistantText,
  evidence: assistantEvidence,
  confidence: IntelligenceConfidenceSchema,
};
export const AssistantMeetingExcerptSchema = z.object({
  segmentId: z.string().uuid(),
  startOffsetMs: z.number().int().nonnegative(),
  endOffsetMs: z.number().int().nonnegative(),
  excerpt: z.string().min(1).max(900),
});
export type AssistantMeetingExcerpt = z.infer<
  typeof AssistantMeetingExcerptSchema
>;
export const AssistantTextOutputSchema = z.object({
  text: assistantText,
  evidenceIds: z.array(z.string().max(100)).max(30),
});
export const AssistantSingleResponseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("conversation"), text: assistantText }),
  z.object({ kind: z.literal("project_overview"), ...assistantGrounding }),
  z.object({ kind: z.literal("repository_answer"), ...assistantGrounding }),
  z.object({ kind: z.literal("investigation"), ...assistantGrounding }),
  z.object({ kind: z.literal("code_review"), ...assistantGrounding }),
  z.object({
    kind: z.literal("implementation_plan"),
    notes: z.array(EngineeringNoteSchema).max(20),
  }),
  z.object({ kind: z.literal("execution_required"), text: assistantText }),
  z.object({
    kind: z.literal("execution_result"),
    passed: z.boolean(),
    changed: z.array(z.string()).max(24),
    tests: z
      .array(
        z.object({ test: z.string(), passed: z.boolean(), detail: z.string() }),
      )
      .max(8),
    diff: z.string().max(131072),
  }),
  z.object({
    kind: z.literal("meeting_answer"),
    text: assistantText,
    source: z.enum(["transcript", "supplied_notes"]),
    excerpts: z.array(AssistantMeetingExcerptSchema).max(8),
  }),
  z.object({
    kind: z.literal("partial"),
    ...assistantGrounding,
    limitation: assistantText,
    meetingExcerpts: z.array(AssistantMeetingExcerptSchema).max(8).optional(),
  }),
]);
export const AssistantResponseSchema = z.discriminatedUnion("kind", [
  AssistantSingleResponseSchema,
  z.object({
    kind: z.literal("compound"),
    replies: z.array(AssistantSingleResponseSchema).min(2).max(4),
  }),
]);
export type AssistantResponse = z.infer<typeof AssistantResponseSchema>;
export type AssistantSingleResponse = z.infer<
  typeof AssistantSingleResponseSchema
>;

export const AssistantExecutionSchema = z.object({
  agentRuntime: z.literal("pi").optional(),
  intent: AssistantIntentSchema,
  strategy: z.enum([
    "conversation",
    "overview",
    "repository",
    "investigation",
    "review",
    "planning",
    "execution",
    "meeting",
  ]),
  repositoryIds: z.array(z.string().uuid()).max(20),
  complexity: z.enum(["simple", "standard", "complex"]),
  planning: z.boolean(),
  retrieval: z.enum(["none", "project_profile", "scoped_index", "transcript"]),
  tier: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  durationMs: z.number().int().nonnegative(),
  contextTokens: z.number().int().nonnegative(),
  modelId: z.string().optional(),
  estimatedMemoryBytes: z.number().int().nonnegative().optional(),
  fallback: z.string().optional(),
  steps: z.array(AssistantIntentSchema).min(2).max(4).optional(),
});
export type AssistantExecution = z.infer<typeof AssistantExecutionSchema>;
export const AssistantActivitySchema = z.object({
  tool: z.string().max(50),
  status: z.enum(["running", "completed", "failed"]),
});
export type AssistantActivity = z.infer<typeof AssistantActivitySchema>;
export const AssistantJobSchema = IntelligenceJobSchema.omit({
  schemaVersion: true,
  notes: true,
}).extend({
  schemaVersion: z.literal("2.0"),
  response: AssistantResponseSchema.nullable(),
  execution: AssistantExecutionSchema.nullable(),
    activity: z.array(AssistantActivitySchema).max(24).optional(),
});
export type AssistantJob = z.infer<typeof AssistantJobSchema>;
