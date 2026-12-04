import { z } from "zod";

export const EventSourceSchema = z.enum([
  "desktop",
  "local-agent",
  "vscode",
  "github",
  "worker",
]);
export const RepositoryContextSchema = z.object({
  repositoryId: z.string().uuid(),
  branch: z.string().max(255).optional(),
  commitSha: z.string().max(128).optional(),
  workingTreeHash: z.string().max(128).optional(),
});

const EventBase = z.object({
  id: z.string().uuid(),
  schemaVersion: z.literal("1.0"),
  workspaceId: z.string().uuid(),
  sessionId: z.string().uuid(),
  source: EventSourceSchema,
  sequence: z.number().int().nonnegative().safe(),
  occurredAt: z.string().datetime({ offset: true }),
  repositoryContext: RepositoryContextSchema.optional(),
});

export const EngineeringEventSchema = z.discriminatedUnion("type", [
  EventBase.extend({
    type: z.literal("audio.chunk.uploaded"),
    artifactId: z.string().uuid(),
    payload: z.object({ durationMs: z.number().int().positive().max(600_000) }),
  }),
  EventBase.extend({
    type: z.literal("screenshot.captured"),
    artifactId: z.string().uuid(),
    payload: z.object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    }),
  }),
  EventBase.extend({
    type: z.literal("ide.context.changed"),
    payload: z.object({
      activeFile: z.string().max(2048).optional(),
      activeSymbol: z.string().max(512).optional(),
      selection: z
        .object({
          startLine: z.number().int().positive(),
          endLine: z.number().int().positive(),
          text: z.string().max(20_000),
        })
        .optional(),
      isDirty: z.boolean().optional(),
    }),
  }),
  EventBase.extend({
    type: z.literal("git.context.changed"),
    payload: z.object({
      branch: z.string().max(255),
      commitSha: z.string().max(128),
      isDirty: z.boolean(),
    }),
  }),
  EventBase.extend({
    type: z.literal("repository.index.completed"),
    payload: z.object({
      snapshotId: z.string().uuid(),
      indexedFileCount: z.number().int().nonnegative(),
    }),
  }),
  EventBase.extend({
    type: z.literal("transcript.segment.created"),
    payload: z.object({
      text: z.string().min(1).max(20_000),
      speakerId: z.string().max(128).optional(),
      startMs: z.number().nonnegative(),
      endMs: z.number().nonnegative(),
    }),
  }),
]);

export type EngineeringEvent = z.infer<typeof EngineeringEventSchema>;
export type EventSource = z.infer<typeof EventSourceSchema>;
export type RepositoryContext = z.infer<typeof RepositoryContextSchema>;

export const EventAcknowledgementSchema = z.object({
  eventId: z.string().uuid(),
  accepted: z.literal(true),
  duplicate: z.boolean(),
  receivedAt: z.string().datetime({ offset: true }),
});
export type EventAcknowledgement = z.infer<typeof EventAcknowledgementSchema>;
