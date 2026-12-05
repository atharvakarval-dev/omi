import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, relative, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { RepositoryEngine, RepositoryIndexReportSchema } from "@omi/repository-engine";
import { ContextEngine } from "@omi/context-engine";

const execFileAsync = promisify(execFile);
const SKIP_DIRECTORIES = new Set([
  ".git",
  ".hg",
  ".svn",
  ".omi",
  "node_modules",
  "vendor",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".venv",
  "venv",
  "target",
]);
const MAX_FILE_BYTES = 1_000_000;
const MAX_FILES = 20_000;

export interface LocalRepositoryIndex {
  readonly rootPath: string;
  readonly name: string;
  readonly branch?: string;
  readonly commitSha?: string;
  readonly fileCount: number;
  readonly skippedLargeFileCount: number;
  readonly inventoryHash: string;
  readonly indexedAt: string;
  readonly files: readonly { path: string; sha256: string; bytes: number }[];
  readonly snapshotId?: string;
  readonly frameworks?: readonly string[];
  readonly stats?: { fileCount: number; symbolCount: number; dependencyCount: number; endpointCount: number; apiCallCount: number };
}

/** Builds a local path/hash inventory. File contents never leave this process. */
export async function indexRepository(
  rootPath: string,
): Promise<LocalRepositoryIndex> {
  const engine = new RepositoryEngine();
  try {
    const registered = await engine.registerRepository(rootPath);
    const result = await engine.indexRepository(registered.repositoryId);
    const inventoryPath = resolve(result.rootPath, ".omi", "index.json");
    const inventory = JSON.parse(await readFile(inventoryPath, "utf8")) as { files: { path: string; sha256: string; bytes: number }[] };
    return {
      rootPath: result.rootPath, name: registered.name, branch: result.branch ?? undefined,
      commitSha: result.commitSha ?? undefined, fileCount: result.stats.fileCount,
      skippedLargeFileCount: result.stats.excludedFileCount, inventoryHash: result.workingTreeHash,
      indexedAt: result.indexedAt, files: inventory.files, snapshotId: result.snapshotId,
      frameworks: result.frameworks, stats: result.stats,
    };
  } finally { engine.close(); }
}

/** Link a local path to the server-issued repository id after authenticated registration. */
export async function linkRepository(rootPath: string, externalRepositoryId: string): Promise<void> {
  const engine = new RepositoryEngine();
  try { await engine.registerRepository(rootPath, { externalRepositoryId }); }
  finally { engine.close(); }
}

/** Search local repository evidence without sending source text to the server. */
export async function searchRepositories(repositoryIds: readonly string[], query: string, limit = 20) {
  const engine = new RepositoryEngine();
  try {
    const result = new ContextEngine(engine.getDatabase()).retrieve({
      schemaVersion: "1.0", repositoryIds: [...repositoryIds], query, limit,
    });
    return result;
  } finally { engine.close(); }
}

export async function reportRepositorySnapshot(connection: OmiConnection, repositoryId: string, index: LocalRepositoryIndex): Promise<void> {
  if (!index.snapshotId || !index.stats || !index.inventoryHash) throw new Error("Repository index metadata is incomplete.");
  const report = RepositoryIndexReportSchema.parse({
    schemaVersion: "1.0", repositoryId, snapshotId: index.snapshotId,
    branch: index.branch ?? "unversioned", commitSha: index.commitSha ?? "0000000000000000000000000000000000000000",
    workingTreeHash: index.inventoryHash, frameworks: index.frameworks ?? [], stats: index.stats, indexedAt: index.indexedAt,
  });
  const response = await fetch(new URL(`/api/v1/repositories/${encodeURIComponent(repositoryId)}/snapshots`, connection.apiUrl), {
    method: "POST", headers: { Authorization: "Bearer " + connection.installationToken, "Content-Type": "application/json" },
    body: JSON.stringify(report), signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Repository snapshot reporting failed (" + response.status + ").");
}

export interface OmiConnection {
  apiUrl: string;
  installationToken: string;
}

export async function registerRepository(
  connection: OmiConnection,
  repository: Pick<LocalRepositoryIndex, "name" | "branch">,
  remoteUrl?: string,
): Promise<{ id: string; name: string; workspaceId: string }> {
  const response = await fetch(
    new URL("/api/v1/repositories", connection.apiUrl),
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + connection.installationToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: repository.name,
        remoteUrl: remoteUrl ? sanitizeRemoteUrl(remoteUrl) : undefined,
        defaultBranch: repository.branch,
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok)
    throw new Error(
      "Repository registration failed (" + response.status + ").",
    );
  return (await response.json()) as {
    id: string;
    name: string;
    workspaceId: string;
  };
}

export function sanitizeRemoteUrl(remoteUrl: string): string {
  try {
    const url = new URL(remoteUrl);
    url.username = "";
    url.password = "";
    url.search = "";
    return url.toString();
  } catch {
    return remoteUrl.replace(/\/\/[^/@\s]+@/g, "//").trim();
  }
}
