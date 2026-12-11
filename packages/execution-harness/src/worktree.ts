import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const execFileAsync = promisify(execFile);

export interface WorktreeLease {
  readonly repositoryPath: string;
  readonly worktreePath: string;
  readonly branchName: string;
  readonly commit: string;
  dispose(): Promise<void>;
}

export async function createOmiWorktree(
  repositoryPath: string,
  executionId: string,
): Promise<WorktreeLease> {
  if (!isAbsolute(repositoryPath))
    throw new Error("Repository path must be absolute.");
  const root = resolve(repositoryPath);
  const branchName = `omi/execution/${executionId}`.replace(
    /[^a-zA-Z0-9._/-]/g,
    "-",
  );
  const parent = await mkdtemp(join(tmpdir(), "omi-execution-"));
  const worktreePath = join(parent, basename(root));
  const commitResult = await execFileAsync(
    "git",
    ["-C", root, "rev-parse", "HEAD"],
    { windowsHide: true, timeout: 10_000 },
  );
  const commit = commitResult.stdout.trim();
  await execFileAsync(
    "git",
    ["-C", root, "worktree", "add", "--detach", worktreePath, commit],
    { windowsHide: true, timeout: 30_000 },
  );
  let disposed = false;
  return {
    repositoryPath: root,
    worktreePath,
    branchName,
    commit,
    async dispose() {
      if (disposed) return;
      disposed = true;
      await execFileAsync(
        "git",
        ["-C", root, "worktree", "remove", "--force", worktreePath],
        { windowsHide: true, timeout: 30_000 },
      ).catch(() => undefined);
      await rm(parent, { recursive: true, force: true });
    },
  };
}
