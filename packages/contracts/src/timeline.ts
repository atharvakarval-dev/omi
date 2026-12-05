import { z } from "zod";

export const SESSION_TIMELINE_SCHEMA_VERSION = "1.0" as const;
export const TimelineSourceSchema = z.enum([
  "microphone",
  "system_audio",
  "screen",
  "ide",
  "repository",
  "transcription",
  "intelligence",
  "manual",
]);
export const SessionTimelineEventSchema = z.object({
  schemaVersion: z.literal(SESSION_TIMELINE_SCHEMA_VERSION),
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  source: TimelineSourceSchema,
  type: z.string().min(1).max(100),
  occurredAt: z.string().datetime({ offset: true }),
  sessionOffsetMs: z.number().int().nonnegative(),
  sequence: z.number().int().nonnegative(),
  artifactId: z.string().uuid().optional(),
  repositoryId: z.string().uuid().optional(),
  snapshotId: z.string().uuid().optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export type SessionTimelineEvent = z.infer<typeof SessionTimelineEventSchema>;

export const CaptureConsentSchema = z.object({
  media: z.enum(["microphone", "system_audio", "screen"]),
  granted: z.boolean(),
  decidedAt: z.string().datetime({ offset: true }),
  scope: z.enum(["once", "session"]).default("once"),
});
export type CaptureConsent = z.infer<typeof CaptureConsentSchema>;
