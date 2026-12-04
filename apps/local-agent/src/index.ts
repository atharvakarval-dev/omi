import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, relative, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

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
}

/** Builds a local path/hash inventory. File contents never leave this process. */
export async function indexRepository(
  rootPath: string,
): Promise<LocalRepositoryIndex> {
  const root = resolve(rootPath);
  const rootInfo = await stat(root);
  if (!rootInfo.isDirectory())
    throw new Error("Repository path must be a directory.");
  const files: { path: string; sha256: string; bytes: number }[] = [];
  let skippedLargeFileCount = 0;
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name))
          await visit(resolve(directory, entry.name));
        continue;
      }
      if (!entry.isFile() || entry.name === ".DS_Store") continue;
      const absolute = resolve(directory, entry.name);
      const info = await stat(absolute);
      if (info.size > MAX_FILE_BYTES) {
        skippedLargeFileCount += 1;
        continue;
      }
      const content = await readFile(absolute);
      const path = relative(root, absolute).split(sep).join("/");
      files.push({
        path,
        sha256: createHash("sha256").update(content).digest("hex"),
        bytes: info.size,
      });
      if (files.length >= MAX_FILES) return;
    }
  };
  await visit(root);
  files.sort((a, b) => a.path.localeCompare(b.path));
  const inventoryHash = createHash("sha256")
    .update(files.map((file) => file.path + "\0" + file.sha256).join("\n"))
    .digest("hex");
  let branch: string | undefined;
  let commitSha: string | undefined;
  try {
    const [branchResult, commitResult] = await Promise.all([
      execFileAsync("git", ["-C", root, "branch", "--show-current"], {
        timeout: 3000,
      }),
      execFileAsync("git", ["-C", root, "rev-parse", "HEAD"], {
        timeout: 3000,
      }),
    ]);
    branch = branchResult.stdout.trim() || undefined;
    commitSha = commitResult.stdout.trim() || undefined;
  } catch {
    /* A directory can be indexed before it is initialized as a Git repository. */
  }

  const result: LocalRepositoryIndex = {
    rootPath: root,
    name: basename(root),
    branch,
    commitSha,
    fileCount: files.length,
    skippedLargeFileCount,
    inventoryHash,
    indexedAt: new Date().toISOString(),
    files,
  };
  const stateDirectory = resolve(root, ".omi");
  await mkdir(stateDirectory, { recursive: true });
  await writeFile(
    resolve(stateDirectory, "index.json"),
    JSON.stringify(result, null, 2),
    { mode: 0o600 },
  );
  await writeFile(resolve(stateDirectory, ".gitignore"), "*\n!.gitignore\n");
  return result;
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
