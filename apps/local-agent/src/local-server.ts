import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { defaultRepositoryDatabasePath } from "@omi/repository-engine";
import {
  DiscussionAnalysisRequestSchema,
  AssistantRequestSchema,
  AssistantPatchPreviewRequestSchema,
  ImplementationApprovalPreviewRequestSchema,
  ImplementationApprovalRequestSchema,
  type AssistantMeetingExcerpt,
  ContextFusionRequestSchema,
  SessionTimelineEventSchema,
  TranscriptionJobCreateSchema,
  VisualEvidenceSchema,
  ExplorerDirectoryRequestSchema,
  ExplorerSearchRequestSchema,
  ExplorerFileRequestSchema,
  ExplorerDiffSchema,
  ExplorerContentSchema,
} from "@omi/contracts";
import { retrieveTemporalEvidence } from "@omi/context-engine";
import { createIntelligenceRuntime } from "./intelligence";
import { PlanExecutionError } from "./plan-execution";
import { resolveSnapshotFile } from "./visual-mapping";
import {
  createOmiWorktree,
  preparePatchReview,
  runApprovedPatch,
  type WorktreeLease,
} from "@omi/execution-harness";

const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_ORIGINS = ["http://127.0.0.1:5173", "http://localhost:5173"];
const execFileAsync = promisify(execFile);

function isPathInside(root: string, candidate: string): boolean {
  const normalizedRoot = resolve(root);
  const normalizedCandidate = resolve(candidate);
  const prefix = normalizedRoot.endsWith(sep)
    ? normalizedRoot
    : normalizedRoot + sep;
  return (
    normalizedCandidate === normalizedRoot ||
    normalizedCandidate.startsWith(prefix)
  );
}
export interface LocalAgentServerOptions {
  readonly port?: number;
  readonly token?: string;
  readonly origins?: readonly string[];
  readonly databasePath?: string;
  readonly inference?: Parameters<typeof createIntelligenceRuntime>[1];
}
export interface RunningLocalAgent {
  readonly server: Server;
  readonly port: number;
  readonly token: string;
  close(): Promise<void>;
}

/** Local-only API. It binds loopback, requires a random bearer capability and restricts browser origins. */
export async function startLocalAgentServer(
  options: LocalAgentServerOptions = {},
): Promise<RunningLocalAgent> {
  const runtime = createIntelligenceRuntime(
    options.databasePath,
    options.inference,
  );
  const executionWorktrees = new Map<string, WorktreeLease>();
  const localDb = runtime.repositories.getDatabase().getDb();
  localDb.exec(
    "CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,title TEXT NOT NULL,started_at TEXT NOT NULL,ended_at TEXT,status TEXT NOT NULL); CREATE TABLE IF NOT EXISTS timeline_events(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,sequence INTEGER NOT NULL,event_json TEXT NOT NULL,UNIQUE(session_id,sequence));",
  );
  const token = options.token ?? (await getOrCreateToken(options.databasePath));
  const origins = new Set(
    options.origins ??
      process.env.OMI_FRONTEND_ORIGINS?.split(",")
        .map((value) => value.trim())
        .filter(Boolean) ??
      DEFAULT_ORIGINS,
  );
  const server = createServer((request, response) => {
    void route(request, response).catch((error: unknown) =>
      respond(response, error instanceof Error ? 400 : 500, {
        error:
          error instanceof Error
            ? error.message
            : "Local agent request failed.",
      }),
    );
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.maxRequestsPerSocket = 100;

  async function route(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const host = request.headers.host?.toLowerCase() ?? "";
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) {
      respond(response, 403, {
        error: "Only loopback Host headers are accepted.",
      });
      return;
    }
    const origin = request.headers.origin;
    if (origin && !origins.has(origin)) {
      respond(response, 403, { error: "Browser origin is not allowlisted." });
      return;
    }
    if (origin) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Authorization,Content-Type",
        "Access-Control-Max-Age": "600",
      });
      response.end();
      return;
    }
    if (!authorized(request, token)) {
      respond(response, 401, { error: "Local agent authentication required." });
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const implementationBase = "/api/v2/implementation-executions";
    if (url.pathname.startsWith(implementationBase + "/")) {
      const path = url.pathname.slice(implementationBase.length);
      try {
        if (path === "/preview" && request.method === "POST") {
          const parsed = ImplementationApprovalPreviewRequestSchema.safeParse(
            await readJson(request, 192 * 1024),
          );
          if (!parsed.success)
            throw new PlanExecutionError(400, "A valid plan is required.");
          respond(response, 200, runtime.executions.preview(parsed.data));
        } else if (path === "/approve" && request.method === "POST") {
          const parsed = ImplementationApprovalRequestSchema.safeParse(
            await readJson(request, 192 * 1024),
          );
          if (!parsed.success)
            throw new PlanExecutionError(
              400,
              "An exact reviewed plan and approval digest are required.",
            );
          respond(
            response,
            202,
            runtime.executions.approve(parsed.data, parsed.data.digest),
          );
        } else {
          const byNote = /^\/by-note\/([0-9a-f-]{36})\/([0-9a-f-]{36})$/i.exec(
            path,
          );
          const match = /^\/([0-9a-f-]{36})(?:\/(retry|cancel))?$/i.exec(path);
          if (byNote && request.method === "GET") {
            respond(
              response,
              200,
              runtime.executions.getForNote(byNote[1], byNote[2]),
            );
          } else if (match && !match[2] && request.method === "GET") {
            const after = Number(url.searchParams.get("after") ?? 0);
            if (!Number.isSafeInteger(after) || after < 0)
              throw new PlanExecutionError(400, "Invalid event cursor.");
            respond(response, 200, runtime.executions.get(match[1], after));
          } else if (match && match[2] && request.method === "POST") {
            respond(
              response,
              200,
              match[2] === "retry"
                ? runtime.executions.retry(match[1])
                : runtime.executions.cancel(match[1]),
            );
          } else
            throw new PlanExecutionError(404, "Execution route not found.");
        }
      } catch (error) {
        if (!(error instanceof PlanExecutionError)) throw error;
        respond(response, error.status, { error: error.message });
      }
      return;
    }
    if (url.pathname === "/api/v1/health" && request.method === "GET") {
      respond(response, 200, { ok: true, service: "omi-local-agent" });
      return;
    }
    if (url.pathname === "/api/v1/visual/runtime" && request.method === "GET") {
      respond(response, 200, await runtime.visual.health());
      return;
    }
    if (
      url.pathname === "/api/v1/visual/evidence" &&
      request.method === "POST"
    ) {
      const body = await readJson(request);
      const parsed = VisualEvidenceSchema.safeParse(body);
      if (!parsed.success) {
        respond(response, 400, { error: "Invalid visual evidence request." });
        return;
      }
      const artifact = runtime.artifactStore?.get(parsed.data.artifactId);
      if (
        !artifact ||
        artifact.sessionId !== parsed.data.sessionId ||
        artifact.source !== "screen" ||
        artifact.mimeType !== "image/png"
      ) {
        respond(response, 403, {
          error: "Screenshot does not belong to this local session.",
        });
        return;
      }
      const session = localDb
        .prepare("SELECT id FROM sessions WHERE id=?")
        .get(parsed.data.sessionId);
      if (!session) {
        respond(response, 404, { error: "Visual session was not found." });
        return;
      }
      const job = await runtime.visual.submit(parsed.data);
      respond(response, 202, { job });
      return;
    }
    const visualSession =
      /^\/api\/v1\/sessions\/([0-9a-f-]{36})\/visual$/i.exec(url.pathname);
    if (visualSession && request.method === "GET") {
      respond(response, 200, {
        jobs: runtime.visual.listJobs(visualSession[1]!),
        evidence: runtime.visual.listEvidence(visualSession[1]!),
      });
      return;
    }
    if (visualSession && request.method === "DELETE") {
      runtime.visual.deleteSession(visualSession[1]!);
      respond(response, 200, { deleted: true });
      return;
    }
    const temporalSession =
      /^\/api\/v1\/sessions\/([0-9a-f-]{36})\/evidence$/i.exec(url.pathname);
    if (temporalSession && request.method === "GET") {
      const startOffsetMs = Number(url.searchParams.get("startOffsetMs"));
      const endOffsetMs = Number(url.searchParams.get("endOffsetMs"));
      const toleranceMs = Number(url.searchParams.get("toleranceMs") ?? 15_000);
      if (
        !Number.isSafeInteger(startOffsetMs) ||
        !Number.isSafeInteger(endOffsetMs) ||
        !Number.isSafeInteger(toleranceMs) ||
        toleranceMs < 0 ||
        toleranceMs > 300_000
      ) {
        respond(response, 400, { error: "Invalid evidence time interval." });
        return;
      }
      const rows = localDb
        .prepare(
          "SELECT event_json FROM timeline_events WHERE session_id=? ORDER BY sequence",
        )
        .all(temporalSession[1]!) as { event_json: string }[];
      const events = rows.map((row) =>
        SessionTimelineEventSchema.parse(JSON.parse(row.event_json)),
      );
      respond(
        response,
        200,
        retrieveTemporalEvidence(
          events,
          { startOffsetMs, endOffsetMs },
          { toleranceMs },
        ),
      );
      return;
    }
    const fusionSession =
      /^\/api\/v1\/sessions\/([0-9a-f-]{36})\/context-fusion$/i.exec(
        url.pathname,
      );
    if (fusionSession && request.method === "GET") {
      const input = loadFusionInput(localDb, runtime, fusionSession[1]!);
      if (!input) {
        respond(response, 404, { error: "Session was not found." });
        return;
      }
      const fingerprint = runtime.fusion.fingerprint(input);
      respond(
        response,
        200,
        runtime.fusion.latest(fusionSession[1]!, fingerprint) ?? null,
      );
      return;
    }
    if (fusionSession && request.method === "POST") {
      const parsed = ContextFusionRequestSchema.safeParse(
        await readJson(request),
      );
      if (!parsed.success || parsed.data.sessionId !== fusionSession[1]) {
        respond(response, 400, { error: "Invalid context fusion request." });
        return;
      }
      const input = loadFusionInput(localDb, runtime, fusionSession[1]!);
      if (!input) {
        respond(response, 404, { error: "Session was not found." });
        return;
      }
      const pkg = runtime.fusion.fuse({
        ...input,
        tokenBudget: parsed.data.tokenBudget,
      });
      respond(response, 201, pkg);
      return;
    }
    if (fusionSession && request.method === "DELETE") {
      runtime.fusion.deleteSession(fusionSession[1]!);
      respond(response, 200, { deleted: true });
      return;
    }
    const fusionSegment =
      /^\/api\/v1\/sessions\/([0-9a-f-]{36})\/context-fusion\/segments\/([0-9a-f-]{36})$/i.exec(
        url.pathname,
      );
    if (fusionSegment && request.method === "PUT") {
      const body = await readJson(request);
      if (
        !body ||
        typeof body !== "object" ||
        typeof (body as Record<string, unknown>).text !== "string"
      ) {
        respond(response, 400, {
          error: "Reviewed discussion text is required.",
        });
        return;
      }
      const currentInput = loadFusionInput(localDb, runtime, fusionSegment[1]!);
      if (!currentInput) {
        respond(response, 404, { error: "Session was not found." });
        return;
      }
      const fingerprint = runtime.fusion.fingerprint(currentInput);
      const current = runtime.fusion.latest(fusionSegment[1]!, fingerprint);
      if (!current || current.status === "stale") {
        respond(response, 409, {
          error: "Context package is stale. Rebuild before editing.",
        });
        return;
      }
      try {
        respond(
          response,
          200,
          runtime.fusion.editSegment(
            fusionSegment[1]!,
            fusionSegment[2]!,
            (body as { text: string }).text,
          ),
        );
      } catch (error) {
        respond(response, 400, {
          error:
            error instanceof Error
              ? error.message
              : "Could not update discussion.",
        });
      }
      return;
    }
    const splitSegment =
      /^\/api\/v1\/sessions\/([0-9a-f-]{36})\/context-fusion\/segments\/([0-9a-f-]{36})\/split$/i.exec(
        url.pathname,
      );
    if (splitSegment && request.method === "POST") {
      const body = await readJson(request);
      if (
        !body ||
        typeof body !== "object" ||
        typeof (body as Record<string, unknown>).text !== "string" ||
        !Number.isSafeInteger((body as Record<string, unknown>).splitAt)
      ) {
        respond(response, 400, {
          error: "Reviewed text and a split cursor are required.",
        });
        return;
      }
      const input = loadFusionInput(localDb, runtime, splitSegment[1]!);
      if (!input) {
        respond(response, 404, { error: "Session was not found." });
        return;
      }
      const current = runtime.fusion.latest(
        splitSegment[1]!,
        runtime.fusion.fingerprint(input),
      );
      if (!current || current.status === "stale") {
        respond(response, 409, {
          error: "Context package is stale. Rebuild before editing.",
        });
        return;
      }
      try {
        respond(
          response,
          200,
          runtime.fusion.splitSegment(
            splitSegment[1]!,
            splitSegment[2]!,
            (body as { text: string }).text,
            (body as { splitAt: number }).splitAt,
          ),
        );
      } catch (error) {
        respond(response, 400, {
          error:
            error instanceof Error
              ? error.message
              : "Could not split discussion.",
        });
      }
      return;
    }
    const mergeSegments =
      /^\/api\/v1\/sessions\/([0-9a-f-]{36})\/context-fusion\/segments\/merge$/i.exec(
        url.pathname,
      );
    if (mergeSegments && request.method === "POST") {
      const body = await readJson(request);
      const ids =
        body && typeof body === "object"
          ? (body as Record<string, unknown>).segmentIds
          : undefined;
      if (
        !Array.isArray(ids) ||
        ids.length !== 2 ||
        !ids.every(
          (id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id),
        )
      ) {
        respond(response, 400, {
          error: "Choose two adjacent discussion IDs.",
        });
        return;
      }
      const input = loadFusionInput(localDb, runtime, mergeSegments[1]!);
      if (!input) {
        respond(response, 404, { error: "Session was not found." });
        return;
      }
      const current = runtime.fusion.latest(
        mergeSegments[1]!,
        runtime.fusion.fingerprint(input),
      );
      if (!current || current.status === "stale") {
        respond(response, 409, {
          error: "Context package is stale. Rebuild before editing.",
        });
        return;
      }
      try {
        respond(
          response,
          200,
          runtime.fusion.mergeSegments(mergeSegments[1]!, ids as string[]),
        );
      } catch (error) {
        respond(response, 400, {
          error:
            error instanceof Error
              ? error.message
              : "Could not merge discussions.",
        });
      }
      return;
    }
    const fusionAnalyze =
      /^\/api\/v1\/context-fusion\/([0-9a-f-]{36})\/analyze$/i.exec(
        url.pathname,
      );
    if (fusionAnalyze && request.method === "POST") {
      const body = await readJson(request);
      const value =
        body && typeof body === "object"
          ? (body as Record<string, unknown>)
          : {};
      const segmentId = value.segmentId;
      const currentInput = loadFusionInput(localDb, runtime, fusionAnalyze[1]!);
      const pkg = currentInput
        ? runtime.fusion.latest(
            fusionAnalyze[1]!,
            runtime.fusion.fingerprint(currentInput),
          )
        : undefined;
      if (!pkg || pkg.status === "stale") {
        respond(response, 409, {
          error:
            "Context package is missing or stale. Rebuild it before analysis.",
        });
        return;
      }
      if (
        typeof segmentId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(segmentId)
      ) {
        respond(response, 400, { error: "A discussion segment is required." });
        return;
      }
      const segment = pkg.segments.find((item) => item.id === segmentId);
      if (!segment) {
        respond(response, 404, { error: "Discussion segment was not found." });
        return;
      }
      const repositoryIds = [
        ...new Set(
          pkg.references.flatMap((reference) =>
            reference.candidates
              .map((candidate) => candidate.repositoryId)
              .filter((id): id is string => Boolean(id)),
          ),
        ),
      ];
      if (!repositoryIds.length) {
        respond(response, 409, {
          error:
            "This discussion has no repository references. Link the relevant repositories and rebuild context first.",
        });
        return;
      }
      const snapshots: Record<string, string> = {};
      for (const reference of pkg.references)
        for (const candidate of reference.candidates)
          if (
            candidate.repositoryId &&
            candidate.snapshotId &&
            !snapshots[candidate.repositoryId]
          )
            snapshots[candidate.repositoryId] = candidate.snapshotId;
      const analysisRequest = DiscussionAnalysisRequestSchema.parse({
        schemaVersion: "1.0",
        discussion: segment.transcript.slice(0, pkg.tokenBudget * 4),
        repositoryIds,
        ...(Object.keys(snapshots).length ? { snapshotIds: snapshots } : {}),
        maxContextTokens: Math.max(512, Math.min(8000, pkg.tokenBudget)),
      });
      respond(response, 202, runtime.jobs.submit(analysisRequest));
      return;
    }
    const visualJob =
      /^\/api\/v1\/visual\/jobs\/([0-9a-f-]{36})(?:\/(retry|cancel))?$/i.exec(
        url.pathname,
      );
    if (visualJob) {
      const [, id, action] = visualJob;
      if (action === "retry" && request.method === "POST") {
        respond(response, runtime.visual.retry(id!) ? 202 : 409, {
          accepted: runtime.visual.getJob(id!)?.status === "queued",
        });
      } else if (action === "cancel" && request.method === "POST") {
        respond(response, runtime.visual.cancel(id!) ? 200 : 409, {
          cancelled: runtime.visual.getJob(id!)?.status === "cancelled",
        });
      } else if (!action && request.method === "GET") {
        const job = runtime.visual.getJob(id!);
        respond(
          response,
          job ? 200 : 404,
          job ?? { error: "OCR job not found." },
        );
      } else respond(response, 405, { error: "Method not allowed." });
      return;
    }
    if (
      url.pathname === "/api/v1/execution/worktrees" &&
      request.method === "POST"
    ) {
      const body = await readJson(request);
      if (
        !body ||
        typeof body !== "object" ||
        typeof (body as Record<string, unknown>).executionId !== "string" ||
        typeof (body as Record<string, unknown>).repositoryId !== "string"
      ) {
        respond(response, 400, {
          error: "Invalid execution worktree request.",
        });
        return;
      }
      const input = body as { executionId: string; repositoryId: string };
      if (
        !/^omi-[a-zA-Z0-9_-]{1,128}$/.test(input.executionId) &&
        !/^[0-9a-f-]{36}$/i.test(input.executionId)
      ) {
        respond(response, 400, { error: "Invalid execution ID." });
        return;
      }
      const database = runtime.repositories.getDatabase();
      const repository = database.getRepository(input.repositoryId);
      if (!repository) {
        respond(response, 404, { error: "Repository not found." });
        return;
      }
      const existing = executionWorktrees.get(input.executionId);
      if (existing) {
        respond(response, 200, {
          executionId: input.executionId,
          worktreePath: existing.worktreePath,
          commit: existing.commit,
        });
        return;
      }
      try {
        const lease = await createOmiWorktree(
          repository.rootPath,
          input.executionId,
        );
        executionWorktrees.set(input.executionId, lease);
        respond(response, 201, {
          executionId: input.executionId,
          worktreePath: lease.worktreePath,
          commit: lease.commit,
        });
      } catch (error) {
        respond(response, 409, {
          error:
            error instanceof Error
              ? error.message.slice(0, 500)
              : "Could not prepare an isolated execution worktree.",
        });
      }
      return;
    }
    const executionWorktree =
      /^\/api\/v1\/execution\/worktrees\/([^/?]+)$/i.exec(url.pathname);
    if (executionWorktree && request.method === "DELETE") {
      const executionId = decodeURIComponent(executionWorktree[1]!);
      const lease = executionWorktrees.get(executionId);
      if (!lease) {
        respond(response, 404, { error: "Execution worktree not found." });
        return;
      }
      await lease.dispose();
      executionWorktrees.delete(executionId);
      respond(response, 200, { cancelled: true, executionId });
      return;
    }
    if (
      url.pathname === "/api/v1/repositories/open-file" &&
      request.method === "POST"
    ) {
      const body = await readJson(request);
      if (
        !body ||
        typeof body !== "object" ||
        typeof (body as Record<string, unknown>).repositoryId !== "string" ||
        typeof (body as Record<string, unknown>).snapshotId !== "string" ||
        typeof (body as Record<string, unknown>).relativePath !== "string"
      ) {
        respond(response, 400, { error: "Invalid indexed file reference." });
        return;
      }
      const input = body as {
        repositoryId: string;
        snapshotId: string;
        relativePath: string;
      };
      try {
        const path = await resolveSnapshotFile(
          runtime.repositories.getDatabase(),
          input,
        );
        respond(response, 200, { path });
      } catch (error) {
        respond(response, 404, {
          error:
            error instanceof Error
              ? error.message.slice(0, 500)
              : "Indexed file is unavailable.",
        });
      }
      return;
    }
    const explorerDirectory =
      /^\/api\/v1\/repositories\/([0-9a-f-]{36})\/explorer\/directory$/i.exec(
        url.pathname,
      );
    if (explorerDirectory && request.method === "POST") {
      const parsed = ExplorerDirectoryRequestSchema.safeParse(
        await readJson(request),
      );
      if (
        !parsed.success ||
        parsed.data.repositoryId !== explorerDirectory[1]
      ) {
        respond(response, 400, {
          error: "Invalid repository explorer request.",
        });
        return;
      }
      const database = runtime.repositories.getDatabase();
      const repository = database.getRepository(parsed.data.repositoryId);
      if (!repository) {
        respond(response, 404, { error: "Repository not found." });
        return;
      }
      const directory = resolve(
        repository.rootPath,
        ...parsed.data.path.split("/").filter(Boolean),
      );
      if (!isPathInside(repository.rootPath, directory)) {
        respond(response, 403, { error: "Path escapes the repository root." });
        return;
      }
      const stat = await lstat(directory);
      if (!stat.isDirectory()) {
        respond(response, 400, { error: "Explorer path is not a directory." });
        return;
      }
      const realDirectory = await realpath(directory);
      if (!isPathInside(await realpath(repository.rootPath), realDirectory)) {
        respond(response, 403, { error: "Path escapes the repository root." });
        return;
      }
      const internalId = database.getInternalRepositoryId(
        repository.repositoryId,
      );
      const indexed = new Set(
        internalId
          ? database
              .getLatestFiles(internalId)
              .map((file) => file.relativePath.replace(/\\/g, "/"))
          : [],
      );
      const gitStatus = new Map<
        string,
        "modified" | "added" | "untracked" | "conflict" | "deleted"
      >();
      let gitAvailable = false;
      try {
        const result = await execFileAsync(
          "git",
          ["-C", repository.rootPath, "--no-pager", "status", "--porcelain=v1"],
          {
            encoding: "utf8",
            windowsHide: true,
            timeout: 10_000,
          },
        );
        gitAvailable = true;
        for (const line of result.stdout.split(/\r?\n/).filter(Boolean)) {
          const code = line.slice(0, 2);
          const path = line.slice(3).replace(/\\/g, "/");
          const status = code.includes("U")
            ? "conflict"
            : code.includes("D")
              ? "deleted"
              : code.includes("?")
                ? "untracked"
                : code.includes("A")
                  ? "added"
                  : code.includes("M") || code.includes("T")
                    ? "modified"
                    : code.trim()
                      ? "modified"
                      : null;
          if (status) gitStatus.set(path, status);
        }
      } catch {
        gitAvailable = false;
      }
      const entries = (await readdir(directory, { withFileTypes: true }))
        .filter(
          (entry) => entry.name !== ".git" && entry.name !== "node_modules",
        )
        .sort((a, b) => {
          if (a.isDirectory() !== b.isDirectory())
            return a.isDirectory() ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
      const sliced = entries.slice(
        parsed.data.offset,
        parsed.data.offset + 100,
      );
      const result = sliced.map((entry) => {
        const path = relative(
          repository.rootPath,
          join(directory, entry.name),
        ).replace(/\\/g, "/");
        return {
          path,
          kind: entry.isDirectory()
            ? ("directory" as const)
            : ("file" as const),
          indexed:
            indexed.has(path) ||
            [...indexed].some((file) => file.startsWith(path + "/")),
          gitStatus: gitStatus.has(path)
            ? gitStatus.get(path)
            : entry.isDirectory()
              ? null
              : null,
          proposalId: null,
        };
      });
      respond(response, 200, {
        schemaVersion: "1.0",
        entries: result,
        nextOffset:
          parsed.data.offset + result.length < entries.length
            ? parsed.data.offset + result.length
            : null,
        gitAvailable,
      });
      return;
    }
    const explorerSearch =
      /^\/api\/v1\/repositories\/([0-9a-f-]{36})\/explorer\/search$/i.exec(
        url.pathname,
      );
    if (explorerSearch && request.method === "POST") {
      const parsed = ExplorerSearchRequestSchema.safeParse(
        await readJson(request),
      );
      if (!parsed.success || parsed.data.repositoryId !== explorerSearch[1]) {
        respond(response, 400, { error: "Invalid repository search request." });
        return;
      }
      const database = runtime.repositories.getDatabase();
      const repository = database.getRepository(parsed.data.repositoryId);
      if (!repository) {
        respond(response, 404, { error: "Repository not found." });
        return;
      }
      const internalId = database.getInternalRepositoryId(
        repository.repositoryId,
      );
      const snapshotId = internalId
        ? database.getLatestSnapshotId(internalId)
        : undefined;
      const query = parsed.data.query.toLowerCase();
      const hits: Array<{
        path: string;
        symbol: string | null;
        line: number | null;
      }> = [];
      if (parsed.data.kind === "file" && internalId && snapshotId) {
        for (const file of database.getLatestFiles(internalId)) {
          if (file.relativePath.toLowerCase().includes(query))
            hits.push({ path: file.relativePath, symbol: null, line: null });
          if (hits.length >= 100) break;
        }
      } else if (internalId && snapshotId) {
        const rows = database
          .getDb()
          .prepare(
            "SELECT sf.relative_path AS path,sv.name AS symbol,sv.start_line AS line FROM snapshot_files sf JOIN file_versions fv ON fv.id=sf.file_version_id JOIN symbol_versions sv ON sv.file_version_id=fv.id WHERE sf.snapshot_id=? AND lower(sv.name) LIKE ? LIMIT 100",
          )
          .all(snapshotId, "%" + query + "%") as Array<{
          path: string;
          symbol: string;
          line: number;
        }>;
        for (const row of rows)
          hits.push({ path: row.path, symbol: row.symbol, line: row.line });
      }
      respond(response, 200, {
        schemaVersion: "1.0",
        snapshotId: snapshotId ?? null,
        hits,
        hasMore: false,
      });
      return;
    }
    const explorerFile =
      /^\/api\/v1\/repositories\/([0-9a-f-]{36})\/explorer\/(?:file|content)$/i.exec(
        url.pathname,
      );
    if (explorerFile && request.method === "POST") {
      const parsed = ExplorerFileRequestSchema.safeParse(
        await readJson(request),
      );
      if (!parsed.success || parsed.data.repositoryId !== explorerFile[1]) {
        respond(response, 400, { error: "Invalid indexed file request." });
        return;
      }
      const database = runtime.repositories.getDatabase();
      const repository = database.getRepository(parsed.data.repositoryId);
      if (!repository) {
        respond(response, 404, { error: "Repository not found." });
        return;
      }
      const file = resolve(repository.rootPath, ...parsed.data.path.split("/"));
      if (!isPathInside(repository.rootPath, file)) {
        respond(response, 403, { error: "Path escapes the repository root." });
        return;
      }
      const realRoot = await realpath(repository.rootPath);
      const realFile = await realpath(file);
      if (!isPathInside(realRoot, realFile)) {
        respond(response, 403, {
          error: "Symlink escapes the repository root.",
        });
        return;
      }
      if (!(await lstat(realFile)).isFile()) {
        respond(response, 404, { error: "Repository file not found." });
        return;
      }
      if (url.pathname.endsWith("/content")) {
        if ((await lstat(realFile)).size > 262144) {
          respond(response, 413, {
            error:
              "Preview supports text files up to 256 KB. Use Open in editor for larger files.",
          });
          return;
        }
        const bytes = await readFile(realFile);
        if (bytes.includes(0)) {
          respond(response, 415, {
            error: "This is a binary file. Use Open in editor to view it.",
          });
          return;
        }
        respond(
          response,
          200,
          ExplorerContentSchema.parse({
            schemaVersion: "1.0",
            path: parsed.data.path,
            content: bytes.toString("utf8"),
          }),
        );
        return;
      }
      respond(response, 200, { schemaVersion: "1.0", path: realFile });
      return;
    }
    const explorerDiff =
      /^\/api\/v1\/repositories\/([0-9a-f-]{36})\/explorer\/diff$/i.exec(
        url.pathname,
      );
    if (explorerDiff && request.method === "POST") {
      const parsed = ExplorerFileRequestSchema.safeParse(
        await readJson(request),
      );
      if (!parsed.success || parsed.data.repositoryId !== explorerDiff[1]) {
        respond(response, 400, { error: "Invalid repository diff request." });
        return;
      }
      const database = runtime.repositories.getDatabase();
      const repository = database.getRepository(parsed.data.repositoryId);
      if (!repository) {
        respond(response, 404, { error: "Repository not found." });
        return;
      }
      try {
        const result = await execFileAsync(
          "git",
          [
            "-C",
            repository.rootPath,
            "--no-pager",
            "diff",
            "--",
            parsed.data.path,
          ],
          {
            encoding: "utf8",
            windowsHide: true,
            timeout: 10_000,
            maxBuffer: 512 * 1024,
          },
        );
        const patch = ExplorerDiffSchema.parse({
          schemaVersion: "1.0",
          patch: result.stdout.slice(0, 131072),
        });
        respond(response, 200, patch);
      } catch {
        respond(response, 200, { schemaVersion: "1.0", patch: "" });
      }
      return;
    }
    if (url.pathname === "/api/v1/repositories" && request.method === "GET") {
      const database = runtime.repositories.getDatabase();
      const repositories = database.listRepositories().map((repository) => {
        const internalId = database.getInternalRepositoryId(
          repository.repositoryId,
        );
        const snapshot = internalId
          ? database.getLatestSnapshot(internalId)
          : undefined;
        return {
          ...repository,
          ...(snapshot
            ? {
                snapshotId: snapshot.id,
                indexedAt: snapshot.indexedAt,
                stats: snapshot.stats,
              }
            : {}),
        };
      });
      respond(response, 200, {
        repositories,
      });
      return;
    }
    if (
      url.pathname === "/api/v1/repositories/index" &&
      request.method === "POST"
    ) {
      const body = await readJson(request);
      const rootPath =
        body && typeof body === "object"
          ? (body as Record<string, unknown>).rootPath
          : undefined;
      if (
        typeof rootPath !== "string" ||
        rootPath.length > 4096 ||
        !isAbsolute(rootPath)
      ) {
        respond(response, 400, {
          error: "Choose a valid absolute project folder.",
        });
        return;
      }
      try {
        const registered =
          await runtime.repositories.registerRepository(rootPath);
        const result = await runtime.repositories.indexRepository(
          registered.repositoryId,
        );
        const repository = runtime.repositories
          .getDatabase()
          .getRepository(registered.repositoryId);
        if (!repository)
          throw new Error(
            "The local repository record could not be loaded after indexing.",
          );
        respond(response, 200, {
          repositoryId: repository.repositoryId,
          name: repository.name,
          rootPath: repository.rootPath,
          snapshotId: result.snapshotId,
          indexedAt: result.indexedAt,
          frameworks: result.frameworks,
          stats: result.stats,
        });
      } catch (error) {
        respond(response, 400, {
          error:
            error instanceof Error
              ? error.message.slice(0, 500)
              : "Could not index this folder.",
        });
      }
      return;
    }
    if (
      url.pathname === "/api/v1/sessions/active" &&
      request.method === "GET"
    ) {
      const session = localDb
        .prepare(
          "SELECT s.id,s.title,s.started_at as startedAt,s.ended_at as endedAt,s.status,COALESCE(MAX(e.sequence)+1,0) as nextSequence FROM sessions s LEFT JOIN timeline_events e ON e.session_id=s.id WHERE s.status='recording' GROUP BY s.id LIMIT 1",
        )
        .get();
      respond(response, 200, { session: session ?? null });
      return;
    }
    const timelineMatch =
      /^\/api\/v1\/sessions\/([0-9a-f-]{36})\/events$/i.exec(url.pathname);
    if (timelineMatch && request.method === "POST") {
      const parsed = SessionTimelineEventSchema.safeParse(
        await readJson(request),
      );
      if (!parsed.success || parsed.data.sessionId !== timelineMatch[1]) {
        respond(response, 400, {
          error: "Invalid timeline event or session mismatch.",
        });
        return;
      }
      const active = localDb
        .prepare("SELECT id FROM sessions WHERE id=? AND status='recording'")
        .get(timelineMatch[1]);
      if (!active) {
        respond(response, 409, {
          error: "The timeline session is not active.",
        });
        return;
      }
      try {
        const event =
          parsed.data.repositoryId && !parsed.data.snapshotId
            ? (() => {
                const row = localDb
                  .prepare(
                    "SELECT s.id FROM snapshots s JOIN repositories r ON r.id=s.repository_id WHERE COALESCE(r.external_id,r.id)=? ORDER BY s.indexed_at DESC LIMIT 1",
                  )
                  .get(parsed.data.repositoryId) as { id: string } | undefined;
                return row
                  ? SessionTimelineEventSchema.parse({
                      ...parsed.data,
                      snapshotId: row.id,
                    })
                  : parsed.data;
              })()
            : parsed.data;
        localDb
          .prepare(
            "INSERT INTO timeline_events(id,session_id,sequence,event_json) VALUES(?,?,?,?)",
          )
          .run(
            event.id,
            event.sessionId,
            event.sequence,
            JSON.stringify(event),
          );
        respond(response, 201, { event });
      } catch {
        respond(response, 409, {
          error: "Timeline event sequence already exists.",
        });
      }
      return;
    }
    if (
      url.pathname === "/api/v1/intelligence/models" &&
      request.method === "GET"
    ) {
      respond(response, 200, await runtime.intelligence.health());
      return;
    }
    if (
      url.pathname === "/api/v1/transcription/runtime" &&
      request.method === "GET"
    ) {
      respond(response, 200, await runtime.transcription.health());
      return;
    }
    if (
      url.pathname === "/api/v1/transcription/jobs" &&
      request.method === "POST"
    ) {
      const parsed = TranscriptionJobCreateSchema.safeParse(
        await readJson(request, 2 * 1024 * 1024),
      );
      if (!parsed.success) {
        respond(response, 400, { error: "Invalid transcription request." });
        return;
      }
      const session = localDb
        .prepare("SELECT id FROM sessions WHERE id=?")
        .get(parsed.data.sessionId);
      if (!session) {
        respond(response, 404, { error: "Session was not found." });
        return;
      }
      for (const chunk of parsed.data.chunks) {
        const artifact = runtime.artifactStore?.get(chunk.artifactId);
        if (
          !artifact ||
          artifact.sessionId !== parsed.data.sessionId ||
          artifact.source !== chunk.source ||
          artifact.mimeType !== "audio/wav"
        ) {
          respond(response, 403, {
            error:
              "An audio artifact does not belong to this session or track source.",
          });
          return;
        }
      }
      try {
        const job = await runtime.transcription.submit(parsed.data);
        respond(response, 202, { job });
      } catch (error) {
        respond(response, 400, {
          error:
            error instanceof Error
              ? error.message
              : "Could not queue transcription.",
        });
      }
      return;
    }
    const transcriptionSession =
      /^\/api\/v1\/sessions\/([0-9a-f-]{36})\/transcription$/i.exec(
        url.pathname,
      );
    if (transcriptionSession && request.method === "GET") {
      respond(response, 200, {
        jobs: runtime.transcription.list(transcriptionSession[1]),
        segments: runtime.transcription.segments(transcriptionSession[1]),
        revisions: runtime.transcription.allRevisions(transcriptionSession[1]),
      });
      return;
    }
    if (transcriptionSession && request.method === "DELETE") {
      runtime.transcription.deleteSession(transcriptionSession[1]);
      respond(response, 200, { deleted: true });
      return;
    }
    const revisionMatch =
      /^\/api\/v1\/transcription\/segments\/([0-9a-f-]{36})\/revisions$/i.exec(
        url.pathname,
      );
    if (revisionMatch && request.method === "POST") {
      const body = await readJson(request);
      if (
        !body ||
        typeof body !== "object" ||
        !("text" in body) ||
        typeof body.text !== "string"
      ) {
        respond(response, 400, { error: "Revision text is required." });
        return;
      }
      try {
        respond(response, 201, {
          revision: runtime.transcription.revise(revisionMatch[1], body.text),
        });
      } catch (error) {
        respond(response, 400, {
          error:
            error instanceof Error
              ? error.message
              : "Could not revise transcript.",
        });
      }
      return;
    }
    const transcriptionJob =
      /^\/api\/v1\/transcription\/jobs\/([0-9a-f-]{36})(?:\/(retry|cancel))?$/i.exec(
        url.pathname,
      );
    if (transcriptionJob) {
      const [, id, action] = transcriptionJob;
      if (action === "retry" && request.method === "POST") {
        const retried = runtime.transcription.retry(id!);
        respond(response, retried ? 202 : 409, { retried });
        return;
      }
      if (action === "cancel" && request.method === "POST") {
        const cancelled = runtime.transcription.cancel(id!);
        respond(response, cancelled ? 200 : 409, { cancelled });
        return;
      }
      if (!action && request.method === "GET") {
        const job = runtime.transcription.get(id!);
        respond(
          response,
          job ? 200 : 404,
          job ?? { error: "Transcription job not found." },
        );
        return;
      }
    }
    if (
      url.pathname === "/api/v1/intelligence/notes" &&
      request.method === "GET"
    ) {
      const rawOffset = url.searchParams.get("offset") ?? "0";
      const offset = Number(rawOffset);
      if (!/^\d+$/.test(rawOffset) || !Number.isSafeInteger(offset)) {
        respond(response, 400, { error: "Invalid notes offset." });
        return;
      }
      respond(response, 200, runtime.jobs.listNotes(offset));
      return;
    }
    if (
      url.pathname === "/api/v2/intelligence/patch-preview" &&
      request.method === "POST"
    ) {
      const parsed = AssistantPatchPreviewRequestSchema.safeParse(
        await readJson(request, 1024 * 1024),
      );
      if (!parsed.success) {
        respond(response, 400, {
          error: "A repository and valid patch review plan are required.",
        });
        return;
      }
      const repository = runtime.repositories
        .getDatabase()
        .getRepository(parsed.data.repositoryId);
      if (!repository) {
        respond(response, 404, {
          error: "The selected repository is not registered.",
        });
        return;
      }
      try {
        const { plan, digest } = preparePatchReview(
          repository.rootPath,
          parsed.data.plan,
        );
        respond(response, 200, {
          schemaVersion: "2.0",
          repositoryId: repository.repositoryId,
          plan,
          digest,
        });
      } catch (error) {
        respond(response, 409, {
          error:
            error instanceof Error
              ? error.message
              : "The patch preview failed.",
        });
      }
      return;
    }
    if (
      url.pathname === "/api/v2/intelligence/jobs" &&
      request.method === "POST"
    ) {
      const parsed = AssistantRequestSchema.safeParse(
        await readJson(request, 1024 * 1024),
      );
      if (!parsed.success) {
        respond(response, 400, { error: "Invalid assistant request." });
        return;
      }
      const input = parsed.data;
      const database = runtime.repositories.getDatabase();
      const repositoryIds = [
        ...new Set(
          input.repositoryIds.map(
            (id) => database.getRepository(id)?.repositoryId,
          ),
        ),
      ];
      if (repositoryIds.some((id) => id === undefined)) {
        respond(response, 404, {
          error: "A selected repository is not registered in this local agent.",
        });
        return;
      }
      const approved = input.approvedPatch;
      const patchRepository =
        repositoryIds.length === 1 && repositoryIds[0]
          ? database.getRepository(repositoryIds[0])
          : undefined;
      if (approved && !patchRepository) {
        respond(response, 400, {
          error: "An approved patch must target one registered repository.",
        });
        return;
      }
      let transcript: string | undefined;
      let meetingExcerpts: AssistantMeetingExcerpt[] | undefined;
      if (input.meetingSessionId) {
        const context = loadFusionInput(
          localDb,
          runtime,
          input.meetingSessionId,
        );
        if (!context) {
          respond(response, 404, {
            error: "The selected local meeting was not found.",
          });
          return;
        }
        const current = runtime.fusion.latest(
          input.meetingSessionId,
          runtime.fusion.fingerprint(context),
        );
        const revisions = new Map(
          context.revisions.map((revision) => [
            revision.segmentId,
            revision.text,
          ]),
        );
        const sections =
          current && current.status !== "stale" && current.segments.length
            ? current.segments.map((segment) => ({
                ...segment,
                text: segment.transcript,
              }))
            : context.transcripts
                .filter((segment) => segment.status === "final")
                .map((segment) => ({
                  ...segment,
                  text: revisions.get(segment.id) ?? segment.text,
                }));
        const terms = [
          ...new Set(input.message.toLowerCase().match(/\b\w{4,}\b/g) ?? []),
        ].slice(0, 24);
        const score = (value: string) =>
          terms.filter((term) => value.toLowerCase().includes(term)).length;
        const midpoints = sections.map((section, index) => ({
          section,
          score: score(section.text),
          index,
        }));
        const ranked = midpoints.some((item) => item.score)
          ? midpoints.sort((a, b) => b.score - a.score).slice(0, 8)
          : midpoints
              .filter(
                (item) =>
                  sections.length <= 8 ||
                  item.index % Math.ceil((sections.length - 1) / 7) === 0 ||
                  item.index === sections.length - 1,
              )
              .slice(0, 8);
        meetingExcerpts = ranked
          .filter(({ section }) => section.text.trim())
          .map(({ section }) => ({
            segmentId: section.id,
            startOffsetMs: section.startOffsetMs,
            endOffsetMs: section.endOffsetMs,
            excerpt: section.text.trim().slice(0, 900),
          }));
        transcript =
          meetingExcerpts
            .map(
              (part) =>
                `[${Math.floor(part.startOffsetMs / 1000)}s] ${part.excerpt}`,
            )
            .join("\n") || undefined;
      }
      respond(
        response,
        202,
        runtime.jobs.submitAssistant(
          {
            ...input,
            repositoryIds: repositoryIds.filter(
              (id): id is string => id !== undefined,
            ),
          },
          {
            transcript,
            meetingExcerpts,
            ...(approved && patchRepository
              ? {
                  applyApprovedPatch: async () => {
                    const { changed, tests, diff, passed } =
                      await runApprovedPatch(
                        patchRepository.rootPath,
                        approved.plan,
                        approved.digest,
                      );
                    return {
                      kind: "execution_result",
                      changed,
                      tests,
                      diff: diff.slice(0, 131072),
                      passed,
                    };
                  },
                }
              : {}),
          },
        ),
      );
      return;
    }
    const assistantMatch =
      /^\/api\/v2\/intelligence\/jobs\/([0-9a-f-]{36})$/i.exec(url.pathname);
    if (
      assistantMatch &&
      (request.method === "GET" || request.method === "DELETE")
    ) {
      const job = runtime.jobs.getAssistant(assistantMatch[1]);
      if (!job) respond(response, 404, { error: "Assistant job not found." });
      else if (request.method === "GET") respond(response, 200, job);
      else {
        const cancelled = runtime.jobs.cancel(job.id);
        respond(response, cancelled ? 200 : 409, { cancelled });
      }
      return;
    }
    if (
      url.pathname === "/api/v1/intelligence/jobs" &&
      request.method === "POST"
    ) {
      const body = await readJson(request);
      const parsed = DiscussionAnalysisRequestSchema.safeParse(body);
      if (!parsed.success) {
        respond(response, 400, {
          error: "Invalid discussion analysis request.",
          issues: parsed.error.issues.map(({ code, path }) => ({ code, path })),
        });
        return;
      }
      for (const repositoryId of parsed.data.repositoryIds)
        if (
          !runtime.repositories
            .getDatabase()
            .getInternalRepositoryId(repositoryId)
        ) {
          respond(response, 404, {
            error:
              "A selected repository is not registered in this local agent.",
          });
          return;
        }
      respond(response, 202, runtime.jobs.submit(parsed.data));
      return;
    }
    const match = /^\/api\/v1\/intelligence\/jobs\/([0-9a-f-]{36})$/i.exec(
      url.pathname,
    );
    if (match && request.method === "GET") {
      const job = runtime.jobs.get(match[1]);
      respond(
        response,
        job ? 200 : 404,
        job ?? { error: "Intelligence job not found." },
      );
      return;
    }
    if (match && request.method === "DELETE") {
      const cancelled =
        Boolean(runtime.jobs.get(match[1])) && runtime.jobs.cancel(match[1]);
      respond(response, cancelled ? 200 : 409, { cancelled });
      return;
    }
    respond(response, 404, { error: "Local agent route not found." });
  }

  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(
      options.port ?? Number(process.env.OMI_AGENT_PORT ?? "4711"),
      "127.0.0.1",
      () => {
        server.off("error", reject);
        resolveListen();
      },
    );
  });
  const address = server.address();
  runtime.executions.start();
  const port =
    typeof address === "object" && address
      ? address.port
      : (options.port ?? 4711);
  return {
    server,
    port,
    token,
    async close() {
      await Promise.all(
        [...executionWorktrees.values()].map((lease) => lease.dispose()),
      );
      executionWorktrees.clear();
      await new Promise<void>((done, reject) =>
        server.close((error) => (error ? reject(error) : done())),
      );
      await runtime.close();
    },
  };
}

function loadFusionInput(
  db: DatabaseSync,
  runtime: ReturnType<typeof createIntelligenceRuntime>,
  sessionId: string,
) {
  const exists = db
    .prepare("SELECT id FROM sessions WHERE id=?")
    .get(sessionId);
  if (!exists) return undefined;
  const rows = db
    .prepare(
      "SELECT event_json FROM timeline_events WHERE session_id=? ORDER BY sequence",
    )
    .all(sessionId) as { event_json: string }[];
  const events = rows.flatMap((row) => {
    try {
      const event = SessionTimelineEventSchema.parse(
        JSON.parse(row.event_json),
      );
      if (
        event.artifactId &&
        runtime.artifactStore &&
        !runtime.artifactStore.get(event.artifactId)
      )
        return [];
      if (event.repositoryId && event.snapshotId) {
        const snapshot = db
          .prepare(
            "SELECT s.id FROM snapshots s JOIN repositories r ON r.id=s.repository_id WHERE s.id=? AND COALESCE(r.external_id,r.id)=?",
          )
          .get(event.snapshotId, event.repositoryId);
        if (!snapshot) return [];
      }
      return [event];
    } catch {
      return [];
    }
  });
  return {
    sessionId,
    events,
    transcripts: runtime.transcription.segments(sessionId),
    revisions: runtime.transcription.allRevisions(sessionId),
    visuals: runtime.visual
      .listEvidence(sessionId)
      .filter(
        (item) =>
          !runtime.artifactStore ||
          Boolean(runtime.artifactStore.get(item.artifactId)),
      ),
  };
}

async function getOrCreateToken(databasePath?: string): Promise<string> {
  const path = resolve(
    dirname(databasePath ?? defaultRepositoryDatabasePath()),
    "local-agent.token",
  );
  await mkdir(dirname(path), { recursive: true });
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile())
      throw new Error("Local agent token path must be a regular file.");
    const existing = (await readFile(path, "utf8")).trim();
    if (!/^[A-Za-z0-9_-]{40,}$/.test(existing))
      throw new Error(
        "Existing local agent token is malformed; remove it and restart the agent to generate a new token.",
      );
    return existing;
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes("must be a regular") ||
        error.message.includes("is malformed"))
    )
      throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const token = randomBytes(32).toString("base64url");
  await writeFile(path, token + "\n", { mode: 0o600, flag: "wx" }).catch(
    async (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
      throw error;
    },
  );
  return (await readFile(path, "utf8")).trim();
}

function authorized(request: IncomingMessage, token: string): boolean {
  const actual =
    request.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
  const left = Buffer.from(actual);
  const right = Buffer.from(token);
  return left.length === right.length && timingSafeEqual(left, right);
}
async function readJson(
  request: IncomingMessage,
  limit = MAX_BODY_BYTES,
): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += data.length;
    if (size > limit)
      throw new Error("Request body exceeds the local API limit.");
    chunks.push(data);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}
function respond(
  response: ServerResponse,
  status: number,
  value: unknown,
): void {
  if (response.headersSent || response.destroyed) return;
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}
