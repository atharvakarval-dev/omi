import { z } from "zod";

export const HealthStatusSchema = z.enum(["ok", "degraded", "unavailable"]);
export const ReadinessSchema = z.object({
  status: HealthStatusSchema,
  version: z.string(),
  dependencies: z.record(z.string(), HealthStatusSchema),
  checkedAt: z.string().datetime({ offset: true }),
});
export type Readiness = z.infer<typeof ReadinessSchema>;
