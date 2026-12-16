import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  Framework,
  RepositoryIndexResult,
  RepositoryIndexStats,
} from "./contracts";
import type {
  AnalyzedSourceFile,
  RepositoryManifest,
  ProjectDocument,
  SourceFileInput,
} from "./types";
import {
  defaultRepositoryName,
  scanRepository,
  validateRepositoryPath,
} from "./path-policy";
import { analyzeRepositorySources } from "./ast-analyzer";
import { RepositoryDatabase, type SnapshotFileInput } from "./persistence";

const execFileAsync = promisify(execFile);
const ZERO_COMMIT = "0000000000000000000000000000000000000000";

export interface RepositoryEngineOptions {
  readonly databasePath?: string;
  readonly allowedRoots?: readonly string[];
}
export interface RegisterRepositoryOptions {
  readonly name?: string;
  readonly externalRepositoryId?: string;
  readonly allowedRoots?: readonly string[];
}

export function defaultRepositoryDatabasePath(): string {
  return resolve(
    process.env.OMI_DATA_DIR ?? join(homedir(), ".omi"),
    "repository-index.sqlite",
  );
}

export class RepositoryEngine {
  private readonly database: RepositoryDatabase;
  private readonly allowedRoots: readonly string[];

  constructor(options: RepositoryEngineOptions = {}) {
    this.database = new RepositoryDatabase(
      options.databasePath ?? defaultRepositoryDatabasePath(),
    );
    this.allowedRoots = options.allowedRoots ?? [];
  }

  async registerRepository(
    rootPath: string,
    options: RegisterRepositoryOptions = {},
  ) {
    const explicitRoots = options.allowedRoots?.length
      ? options.allowedRoots
      : this.allowedRoots;
    const root = await validateRepositoryPath(
      rootPath,
      explicitRoots.length ? explicitRoots : [rootPath],
    );
    const name = options.name?.trim() || defaultRepositoryName(root);
    return this.database.registerRepository(
      root,
      name,
      options.externalRepositoryId,
    );
  }

  async indexRepository(identifier: string): Promise<RepositoryIndexResult> {
    let repository = this.database.getRepository(identifier);
    if (!repository) {
      const root = resolve(identifier);
      repository = await this.registerRepository(root);
    }
    const root = await validateRepositoryPath(repository.rootPath, [
      repository.rootPath,
    ]);
    const internalId = this.database.getInternalRepositoryId(
      repository.repositoryId,
    );
    if (!internalId)
      throw new Error("Repository registration was lost from the local index.");
    const jobId = this.database.startJob(internalId);
    try {
      const scan = await scanRepository({
        rootPath: root,
        allowedRoots: [root],
      });
      const previousFiles = this.database.getLatestFiles(internalId);
      const previousByPath = new Map(
        previousFiles.map((file) => [file.relativePath, file]),
      );
      const presentPaths = new Set(scan.files.map((file) => file.relativePath));
      const previousMissing = new Map(
        previousFiles
          .filter((file) => !presentPaths.has(file.relativePath))
          .map((file) => [file.contentHash, file]),
      );
      const changedFiles: SourceFileInput[] = [];
      const reuseByPath = new Map<string, string>();
      const renameByPath = new Map<string, string>();
      for (const file of scan.files) {
        const previous = previousByPath.get(file.relativePath);
        if (previous && previous.contentHash === file.contentHash) {
          reuseByPath.set(file.relativePath, previous.fileVersionId);
          continue;
        }
        const renamed = !previous
          ? previousMissing.get(file.contentHash)
          : undefined;
        if (renamed) {
          renameByPath.set(file.relativePath, renamed.fileId);
          previousMissing.delete(file.contentHash);
        }
        changedFiles.push(file);
      }

      const analysis = analyzeRepositorySources(
        root,
        changedFiles,
        scan.manifests,
      );
      const analyzedByPath = new Map(
        analysis.files.map((file) => [file.relativePath, file]),
      );
      const frameworks = detectFrameworksForScan(
        analysis.frameworks,
        scan.files,
      );
      const [branch, commitSha] = await readGitState(root);
      const workingTreeHash = hashWorkingTree(
        scan.files,
        scan.manifests,
        scan.projectDocuments,
        frameworks,
        branch,
        commitSha,
      );
      const existingSnapshot = this.database.getSnapshotByHash(
        internalId,
        workingTreeHash,
      );
      if (existingSnapshot) {
        this.database.touchSnapshot(
          existingSnapshot.id,
          new Date().toISOString(),
        );
        this.database.completeJob(jobId, "ready");
        return makeResult(
          repository.repositoryId,
          root,
          existingSnapshot.id,
          existingSnapshot.branch,
          existingSnapshot.commitSha,
          existingSnapshot.workingTreeHash,
          existingSnapshot.frameworks,
          existingSnapshot.stats,
          new Date().toISOString(),
        );
      }

      const snapshotId = randomUUID();
      const indexedAt = new Date().toISOString();
      const snapshotFiles: SnapshotFileInput[] = scan.files.map((file) => {
        const parsed = analyzedByPath.get(file.relativePath);
        return {
          file: parsed ?? {
            ...file,
            symbols: [],
            dependencies: [],
            endpoints: [],
            apiCalls: [],
            relations: [],
          },
          reuseVersionId: reuseByPath.get(file.relativePath),
          renameFileId: renameByPath.get(file.relativePath),
        };
      });
      const stats: RepositoryIndexStats = {
        fileCount: scan.files.length,
        symbolCount: 0,
        dependencyCount: 0,
        endpointCount: 0,
        apiCallCount: 0,
        excludedFileCount: scan.excludedFileCount,
        reusedFileVersionCount: reuseByPath.size,
      };
      this.database.writeSnapshot({
        repositoryId: internalId,
        snapshot: { snapshotId, branch, commitSha, workingTreeHash, indexedAt },
        frameworks,
        files: snapshotFiles,
        projectDocuments: scan.projectDocuments,
        stats,
      });
      const complete = this.database.getLatestSnapshot(internalId);
      if (!complete)
        throw new Error(
          "Index transaction completed without a readable snapshot.",
        );
      await writeLegacyInventory(
        root,
        repository.repositoryId,
        complete.id,
        complete.workingTreeHash,
        scan.files,
      );
      this.database.completeJob(jobId, "ready");
      return makeResult(
        repository.repositoryId,
        root,
        complete.id,
        complete.branch,
        complete.commitSha,
        complete.workingTreeHash,
        complete.frameworks,
        complete.stats,
        complete.indexedAt,
      );
    } catch (error) {
      this.database.completeJob(
        jobId,
        "failed",
        error instanceof Error ? error.message : "Indexing failed.",
      );
      throw error;
    }
  }

  getRepository(identifier: string) {
    return this.database.getRepository(identifier);
  }
  getDatabase(): RepositoryDatabase {
    return this.database;
  }
  close(): void {
    this.database.close();
  }
}

function detectFrameworksForScan(
  frameworks: readonly Framework[],
  files: readonly SourceFileInput[],
): Framework[] {
  const result = new Set(frameworks);
  if (files.some((file) => file.language === "typescript"))
    result.add("typescript");
  return [...result].sort();
}

async function readGitState(
  root: string,
): Promise<[string | null, string | null]> {
  try {
    const [branch, commit] = await Promise.all([
      execFileAsync("git", ["-C", root, "branch", "--show-current"], {
        timeout: 3000,
        maxBuffer: 64_000,
      }),
      execFileAsync("git", ["-C", root, "rev-parse", "HEAD"], {
        timeout: 3000,
        maxBuffer: 64_000,
      }),
    ]);
    return [branch.stdout.trim() || null, commit.stdout.trim() || null];
  } catch {
    return [null, null];
  }
}

function hashWorkingTree(
  files: readonly SourceFileInput[],
  manifests: readonly RepositoryManifest[],
  projectDocuments: readonly ProjectDocument[],
  frameworks: readonly Framework[],
  branch: string | null,
  commitSha: string | null,
): string {
  const entries = files.map(
    (file) => file.relativePath + "\0" + file.contentHash,
  );
  entries.push(
    ...projectDocuments.map(
      (document) =>
        "profile\0" + document.relativePath + "\0" + document.contentHash,
    ),
    ...manifests.map(
      (item) =>
        item.path + "\0" + (item.contentHash ?? item.dependencies.join(",")),
    ),
  );
  entries.push(
    "frameworks\0" + frameworks.join(","),
    "branch\0" + (branch ?? ""),
    "commit\0" + (commitSha ?? ZERO_COMMIT),
  );
  entries.sort();
  return createHash("sha256").update(entries.join("\n")).digest("hex");
}

function makeResult(
  repositoryId: string,
  rootPath: string,
  snapshotId: string,
  branch: string | null,
  commitSha: string | null,
  workingTreeHash: string,
  frameworks: readonly Framework[],
  stats: RepositoryIndexStats,
  indexedAt: string,
): RepositoryIndexResult {
  return {
    schemaVersion: "1.0",
    repositoryId,
    snapshotId,
    rootPath,
    branch,
    commitSha,
    workingTreeHash,
    frameworks: [...frameworks],
    stats,
    indexedAt,
    complete: true,
  };
}

async function writeLegacyInventory(
  root: string,
  repositoryId: string,
  snapshotId: string,
  workingTreeHash: string,
  files: readonly SourceFileInput[],
): Promise<void> {
  const directory = resolve(root, ".omi");
  await mkdir(directory, { recursive: true });
  const directoryInfo = await lstat(directory);
  if (
    directoryInfo.isSymbolicLink() ||
    !directoryInfo.isDirectory() ||
    !isWithin(root, await realpath(directory))
  )
    throw new Error(
      "Repository .omi state directory must be a real directory inside the repository.",
    );
  for (const name of [".gitignore", "index.json"]) {
    try {
      if ((await lstat(resolve(directory, name))).isSymbolicLink())
        throw new Error(
          "Refusing to write through a symlink in repository .omi state.",
        );
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Refusing"))
        throw error;
    }
  }
  await writeFile(resolve(directory, ".gitignore"), "*\n!.gitignore\n");
  await writeFile(
    resolve(directory, "index.json"),
    JSON.stringify(
      {
        repositoryId,
        snapshotId,
        workingTreeHash,
        indexedAt: new Date().toISOString(),
        fileCount: files.length,
        files: files.map((file) => ({
          path: file.relativePath,
          sha256: file.contentHash,
          bytes: file.sizeBytes,
        })),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
}

function isWithin(root: string, candidate: string): boolean {
  const relativePath = resolve(root).toLowerCase();
  const targetPath = resolve(candidate).toLowerCase();
  return (
    targetPath === relativePath ||
    targetPath.startsWith(
      relativePath + (process.platform === "win32" ? "\\" : "/"),
    )
  );
}
