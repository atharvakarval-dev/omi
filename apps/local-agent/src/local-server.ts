import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { defaultRepositoryDatabasePath } from "@omi/repository-engine";
import { DiscussionAnalysisRequestSchema } from "@omi/contracts";
import { createIntelligenceRuntime } from "./intelligence";

const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_ORIGINS = ["http://127.0.0.1:5173", "http://localhost:5173"];
export interface LocalAgentServerOptions {
  readonly port?: number;
  readonly token?: string;
  readonly origins?: readonly string[];
  readonly databasePath?: string;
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
  const runtime = createIntelligenceRuntime(options.databasePath);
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
    if (url.pathname === "/api/v1/health" && request.method === "GET") {
      respond(response, 200, { ok: true, service: "omi-local-agent" });
      return;
    }
    if (url.pathname === "/api/v1/repositories" && request.method === "GET") {
      respond(response, 200, {
        repositories: runtime.repositories.getDatabase().listRepositories(),
      });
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
      const cancelled = runtime.jobs.cancel(match[1]);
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
  const port =
    typeof address === "object" && address
      ? address.port
      : (options.port ?? 4711);
  return {
    server,
    port,
    token,
    async close() {
      await new Promise<void>((done, reject) =>
        server.close((error) => (error ? reject(error) : done())),
      );
      await runtime.close();
    },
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
async function readJson(request: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += data.length;
    if (size > MAX_BODY_BYTES)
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
