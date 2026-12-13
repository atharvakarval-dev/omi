import { z } from "zod";

// One portable representation across SQLite, HTTP, Electron and the renderer.
export const ExplorerPathSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) =>
    value
      .split("/")
      .every(
        (part) =>
          part.length > 0 &&
          part !== "." &&
          part !== ".." &&
          !/[\\:\x00-\x1f\x7f]/.test(part) &&
          !/[. ]$/.test(part) &&
          !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      ),
  );
const request = z.object({
  schemaVersion: z.literal("1.0"),
  repositoryId: z.string().uuid(),
});
export const ExplorerDirectoryRequestSchema = request.extend({
  path: z.union([z.literal(""), ExplorerPathSchema]),
  offset: z.number().int().min(0).max(50000),
});
export const ExplorerSearchRequestSchema = request.extend({
  query: z.string().trim().min(1).max(200),
  kind: z.enum(["file", "symbol"]),
});
export const ExplorerFileRequestSchema = request.extend({
  path: ExplorerPathSchema,
  line: z.number().int().min(1).max(10_000_000).optional(),
});
export const ExplorerResolvedFileSchema = z.object({
  schemaVersion: z.literal("1.0"),
  path: z.string().min(1).max(4096),
});
export const ExplorerContentSchema = z.object({
  schemaVersion: z.literal("1.0"),
  path: ExplorerPathSchema,
  content: z.string().max(262144),
});
export type ExplorerContent = z.infer<typeof ExplorerContentSchema>;
export const ExplorerEntrySchema = z.object({
  path: ExplorerPathSchema,
  kind: z.enum(["file", "directory"]),
  indexed: z.boolean(),
  gitStatus: z
    .enum(["modified", "added", "untracked", "conflict", "deleted"])
    .nullable(),
  proposalId: z.string().uuid().nullable(),
});
export const ExplorerDirectorySchema = z.object({
  schemaVersion: z.literal("1.0"),
  entries: z.array(ExplorerEntrySchema).max(100),
  nextOffset: z.number().int().nonnegative().nullable(),
  gitAvailable: z.boolean(),
});
export const ExplorerHitSchema = z.object({
  path: ExplorerPathSchema,
  symbol: z.string().nullable(),
  line: z.number().int().positive().nullable(),
});
export const ExplorerSearchSchema = z.object({
  schemaVersion: z.literal("1.0"),
  snapshotId: z.string().uuid().nullable(),
  hits: z.array(ExplorerHitSchema).max(100),
  hasMore: z.boolean(),
});
export const ExplorerDiffSchema = z.object({
  schemaVersion: z.literal("1.0"),
  patch: z.string().max(131072),
});
export type ExplorerEntry = z.infer<typeof ExplorerEntrySchema>;
export type ExplorerHit = z.infer<typeof ExplorerHitSchema>;
export type ExplorerDirectoryRequest = z.infer<
  typeof ExplorerDirectoryRequestSchema
>;
export type ExplorerSearchRequest = z.infer<typeof ExplorerSearchRequestSchema>;
export type ExplorerFileRequest = z.infer<typeof ExplorerFileRequestSchema>;
export type ExplorerDirectory = z.infer<typeof ExplorerDirectorySchema>;
export type ExplorerSearch = z.infer<typeof ExplorerSearchSchema>;
export type ExplorerDiff = z.infer<typeof ExplorerDiffSchema>;
