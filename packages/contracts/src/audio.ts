import { z } from "zod";

export const AUDIO_SCHEMA_VERSION = "1.0" as const;
export const AudioTrackSchema = z.object({
  schemaVersion: z.literal(AUDIO_SCHEMA_VERSION),
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  source: z.enum(["microphone", "system_audio"]),
  label: z.string().min(1).max(120),
  sampleRateHz: z.literal(16_000),
  channels: z.literal(1),
  startedAt: z.string().datetime({ offset: true }),
});
export type AudioTrack = z.infer<typeof AudioTrackSchema>;

export const AudioChunkSchema = z.object({
  schemaVersion: z.literal(AUDIO_SCHEMA_VERSION),
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  trackId: z.string().uuid(),
  artifactId: z.string().uuid(),
  sequence: z.number().int().nonnegative(),
  startOffsetMs: z.number().int().nonnegative(),
  endOffsetMs: z.number().int().positive(),
  sampleRateHz: z.literal(16_000),
  channels: z.literal(1),
  gapBeforeMs: z.number().int().nonnegative().default(0),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  byteLength: z.number().int().positive().max(200_000),
});
export type AudioChunk = z.infer<typeof AudioChunkSchema>;

export const AudioCaptureEventSchema = z.object({
  schemaVersion: z.literal(AUDIO_SCHEMA_VERSION),
  event: z.enum([
    "started",
    "paused",
    "resumed",
    "stopped",
    "failed",
    "discontinuity",
  ]),
  sessionId: z.string().uuid(),
  trackId: z.string().uuid().optional(),
  source: z.enum(["microphone", "system_audio"]).optional(),
  occurredAt: z.string().datetime({ offset: true }),
  sessionOffsetMs: z.number().int().nonnegative(),
  message: z.string().max(500).optional(),
  gapDurationMs: z.number().int().positive().max(60_000).optional(),
});
export type AudioCaptureEvent = z.infer<typeof AudioCaptureEventSchema>;

export const TranscriptionJobStatusSchema = z.enum([
  "queued",
  "running",
  "deferred",
  "completed",
  "failed",
  "cancelled",
]);
export type TranscriptionJobStatus = z.infer<
  typeof TranscriptionJobStatusSchema
>;

export const TranscriptionJobSchema = z.object({
  schemaVersion: z.literal(AUDIO_SCHEMA_VERSION),
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  mode: z.enum(["live", "deferred", "capture-only"]),
  status: TranscriptionJobStatusSchema,
  artifactIds: z.array(z.string().uuid()).max(20_000),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  error: z.string().max(1000).optional(),
  progress: z.number().min(0).max(1),
});
export type TranscriptionJob = z.infer<typeof TranscriptionJobSchema>;

export const TranscriptSegmentSchema = z.object({
  schemaVersion: z.literal(AUDIO_SCHEMA_VERSION),
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  trackId: z.string().uuid(),
  artifactId: z.string().uuid(),
  startOffsetMs: z.number().int().nonnegative(),
  endOffsetMs: z.number().int().nonnegative(),
  text: z.string().min(1).max(20_000),
  language: z.string().max(32).optional(),
  status: z.enum(["partial", "final"]),
  model: z.object({
    provider: z.string(),
    name: z.string(),
    version: z.string(),
  }),
});
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;

export const TranscriptRevisionSchema = z.object({
  schemaVersion: z.literal(AUDIO_SCHEMA_VERSION),
  id: z.string().uuid(),
  segmentId: z.string().uuid(),
  text: z.string().min(1).max(20_000),
  revisedAt: z.string().datetime({ offset: true }),
});
export type TranscriptRevision = z.infer<typeof TranscriptRevisionSchema>;

export const TranscriptionJobCreateSchema = z.object({
  schemaVersion: z.literal(AUDIO_SCHEMA_VERSION),
  sessionId: z.string().uuid(),
  mode: z.enum(["live", "deferred", "capture-only"]),
  chunks: z
    .array(
      z.object({
        artifactId: z.string().uuid(),
        trackId: z.string().uuid(),
        source: z.enum(["microphone", "system_audio"]),
        startOffsetMs: z.number().int().nonnegative(),
        endOffsetMs: z.number().int().positive(),
      }),
    )
    .max(20_000),
});
export type TranscriptionJobCreate = z.infer<
  typeof TranscriptionJobCreateSchema
>;
