import { z } from "zod";

export const VISUAL_SCHEMA_VERSION = "1.0" as const;
export const ScreenSourceSchema = z.object({
  type: z.enum(["screen", "window"]),
  sourceName: z.string().min(1).max(512),
  applicationName: z.string().max(256).optional(),
  windowTitle: z.string().max(512).optional(),
});
export type ScreenSource = z.infer<typeof ScreenSourceSchema>;

export const ScreenshotCaptureReasonSchema = z.enum([
  "manual",
  "visual_change",
  "window_change",
  "ide_change",
  "combined",
]);
export type ScreenshotCaptureReason = z.infer<
  typeof ScreenshotCaptureReasonSchema
>;

export const ScreenshotSignificanceSchema = z.object({
  visualDifference: z.number().min(0).max(100),
  textDifference: z.number().min(0).max(100).default(0),
  applicationOrWindowChanged: z.boolean().default(false),
  activeIdeFileChanged: z.boolean().default(false),
  manualBookmark: z.boolean().default(false),
  score: z.number().int().min(0).max(100),
  threshold: z.number().int().min(0).max(100),
  shouldCapture: z.boolean(),
  reason: ScreenshotCaptureReasonSchema,
});
export type ScreenshotSignificance = z.infer<
  typeof ScreenshotSignificanceSchema
>;

export const VisualRepositoryMatchSchema = z.object({
  id: z.string().uuid(),
  repositoryId: z.string().uuid(),
  snapshotId: z.string().uuid(),
  relativePath: z.string().min(1).max(2048),
  symbolName: z.string().max(512).optional(),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  evidenceIds: z.array(z.string().uuid()).max(100),
  retrievalScore: z.number().min(0).max(1),
  relationship: z.literal("inferred"),
  evidence: z.string().max(1000),
});
export type VisualRepositoryMatch = z.infer<typeof VisualRepositoryMatchSchema>;

export const VisualEvidenceSchema = z.object({
  schemaVersion: z.literal(VISUAL_SCHEMA_VERSION),
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  artifactId: z.string().uuid(),
  sessionOffsetMs: z.number().int().nonnegative(),
  source: ScreenSourceSchema,
  sourceId: z.string().min(1).max(256),
  captureReason: ScreenshotCaptureReasonSchema,
  significance: ScreenshotSignificanceSchema,
  significanceScore: z.number().int().min(0).max(100),
  imageHash: z.string().regex(/^[a-f0-9]{16}$/),
  extractedText: z.string().max(100_000).optional(),
  detectedEntities: z.array(z.string().max(256)).max(200).default([]),
  repositoryMatches: z.array(VisualRepositoryMatchSchema).max(100).default([]),
  processingStatus: z
    .enum(["pending", "processing", "completed", "deferred", "failed"])
    .default("pending"),
});
export type VisualEvidence = z.infer<typeof VisualEvidenceSchema>;

export const ScreenCaptureEventSchema = z.object({
  schemaVersion: z.literal(VISUAL_SCHEMA_VERSION),
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  occurredAt: z.string().datetime({ offset: true }),
  sessionOffsetMs: z.number().int().nonnegative(),
  event: z.enum([
    "monitor_started",
    "monitor_paused",
    "monitor_resumed",
    "monitor_stopped",
    "source_unavailable",
    "bookmark_requested",
  ]),
  source: ScreenSourceSchema.optional(),
  message: z.string().max(500).optional(),
});
export type ScreenCaptureEvent = z.infer<typeof ScreenCaptureEventSchema>;

export const OCRJobStatusSchema = z.enum([
  "queued",
  "running",
  "deferred",
  "completed",
  "failed",
  "cancelled",
]);
export type OCRJobStatus = z.infer<typeof OCRJobStatusSchema>;

export const OCRJobSchema = z.object({
  schemaVersion: z.literal(VISUAL_SCHEMA_VERSION),
  id: z.string().uuid(),
  evidenceId: z.string().uuid(),
  sessionId: z.string().uuid(),
  artifactId: z.string().uuid(),
  status: OCRJobStatusSchema,
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  error: z.string().max(1000).optional(),
});
export type OCRJob = z.infer<typeof OCRJobSchema>;

export const OCRRegionSchema = z.object({
  text: z.string().min(1).max(4000),
  left: z.number().int().nonnegative(),
  top: z.number().int().nonnegative(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  confidence: z.number().min(0).max(100).optional(),
});
export type OCRRegion = z.infer<typeof OCRRegionSchema>;

export const OCRResultSchema = z.object({
  schemaVersion: z.literal(VISUAL_SCHEMA_VERSION),
  id: z.string().uuid(),
  evidenceId: z.string().uuid(),
  sessionId: z.string().uuid(),
  artifactId: z.string().uuid(),
  extractedText: z.string().max(100_000),
  regions: z.array(OCRRegionSchema).max(20_000),
  detectedEntities: z.array(z.string().max(256)).max(200),
  provider: z.string().min(1).max(80),
  language: z.string().min(2).max(32),
  completedAt: z.string().datetime({ offset: true }),
});
export type OCRResult = z.infer<typeof OCRResultSchema>;

export const VisualProcessingStatusSchema = z.enum([
  "pending",
  "processing",
  "completed",
  "deferred",
  "failed",
]);
export type VisualProcessingStatus = z.infer<
  typeof VisualProcessingStatusSchema
>;
