import { z } from "zod";
import { PatchReviewScopeSchema } from "./patch-review";

export const ImplementationApprovalPreviewRequestSchema = z
  .object({
    schemaVersion: z.literal("2.0"),
    jobId: z.string().uuid(),
    noteId: z.string().uuid(),
    planText: z.string().trim().min(1).max(30_000),
  })
  .strict();
export const ImplementationApprovalRequestSchema =
  ImplementationApprovalPreviewRequestSchema.extend({
    digest: z.string().regex(/^[0-9a-f]{64}$/),
  });
export const ImplementationEditsSchema = z
  .object({
    edits: z
      .array(
        z
          .object({
            path: z.string().max(240),
            source: z.string().min(1).max(65536),
          })
          .strict(),
      )
      .min(1)
      .max(12),
  })
  .strict();
const sourcePath = z
  .string()
  .max(240)
  .regex(
    /^(?:apps|packages)\/[a-z0-9_-]+\/src\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+\.(?:tsx?|mts|cts)$/,
  )
  .refine(
    (path) => !path.split("/").some((part) => part === "." || part === ".."),
  );
export const TypeScriptImplementationScopeSchema = z.object({
  kind: z.literal("pnpm-typescript"),
  schemaVersion: z.literal("1.0"),
  baseCommit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  packageName: z.string().regex(/^@omi\/[a-z0-9-]+$/),
  writable: z.array(sourcePath).min(1).max(12),
  tests: z.tuple([
    z.literal("build"),
    z.literal("typecheck"),
    z.literal("test"),
  ]),
});
export type TypeScriptImplementationScope = z.infer<
  typeof TypeScriptImplementationScopeSchema
>;
export const ImplementationApprovalPreviewSchema = z.object({
  schemaVersion: z.literal("2.0"),
  repositoryId: z.string().uuid(),
  repositoryName: z.string(),
  scope: z.union([TypeScriptImplementationScopeSchema, PatchReviewScopeSchema]),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ImplementationApprovalPreviewRequest = z.infer<
  typeof ImplementationApprovalPreviewRequestSchema
>;
export type ImplementationApprovalPreview = z.infer<
  typeof ImplementationApprovalPreviewSchema
>;

export const ImplementationStateSchema = z.enum([
  "queued",
  "initializing",
  "executing",
  "verifying",
  "completed",
  "blocked",
  "failed",
  "cancelled",
  "interrupted",
]);
export type ImplementationState = z.infer<typeof ImplementationStateSchema>;
export const ImplementationReportSchema = z.object({
  workspacePath: z.string().nullable(),
  baseline: z.string().nullable(),
  changed: z.array(z.string()).max(12),
  diff: z.string().max(131072),
  addedLines: z.number().int().nonnegative(),
  removedLines: z.number().int().nonnegative(),
  tests: z
    .array(
      z.object({ test: z.string(), passed: z.boolean(), detail: z.string() }),
    )
    .max(8),
});
export type ImplementationReport = z.infer<typeof ImplementationReportSchema>;
export const ImplementationExecutionSchema = z.object({
  schemaVersion: z.literal("2.0"),
  id: z.string().uuid(),
  jobId: z.string().uuid(),
  noteId: z.string().uuid(),
  state: ImplementationStateSchema,
  objective: z.string().max(1000),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  error: z.string().max(1000).nullable(),
  report: ImplementationReportSchema.nullable(),
});
export type ImplementationExecution = z.infer<
  typeof ImplementationExecutionSchema
>;
export const ImplementationEventSchema = z.object({
  schemaVersion: z.literal("2.0"),
  executionId: z.string().uuid(),
  eventId: z.string().uuid(),
  sequence: z.number().int().positive(),
  at: z.string().datetime({ offset: true }),
  state: ImplementationStateSchema,
  type: z.enum([
    "approval.recorded",
    "execution.queued",
    "execution.started",
    "model.initializing",
    "model.ready",
    "tool.started",
    "tool.completed",
    "tool.failed",
    "file.read",
    "file.modified",
    "assistant.message.completed",
    "verification.started",
    "verification.completed",
    "execution.completed",
    "execution.failed",
    "execution.blocked",
    "execution.cancelled",
    "execution.interrupted",
  ]),
  message: z.string().max(1000),
  path: z.string().max(240).optional(),
});
export type ImplementationEvent = z.infer<typeof ImplementationEventSchema>;
export const ImplementationExecutionPageSchema = z.object({
  execution: ImplementationExecutionSchema,
  events: z.array(ImplementationEventSchema).max(100),
});
