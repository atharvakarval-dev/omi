import { z } from "zod";

const modulePath = z
  .string()
  .max(240)
  .regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.m?js$/);
export const PatchReviewPlanSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    baseCommit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
    modules: z.array(modulePath).min(1).max(24),
    writable: z.array(modulePath).min(1).max(12),
    tests: z.array(modulePath).min(1).max(8),
    patch: z.string().min(1).max(131072),
  })
  .strict();
export type PatchReviewPlan = z.infer<typeof PatchReviewPlanSchema>;
export const PatchReviewScopeSchema = PatchReviewPlanSchema.omit({
  patch: true,
});
export type PatchReviewScope = z.infer<typeof PatchReviewScopeSchema>;
