import { execFile, spawn } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  TypeScriptImplementationScopeSchema,
  type TypeScriptImplementationScope,
  type ImplementationReport,
} from "@omi/contracts";
import { runLocalGit as git } from "./patch-runner";

function readCommitted(root: string, commit: string, path: string): string {
  const entry = git(root, ["ls-tree", commit, "--", path]).toString();
  const hash = /^100644 blob ([0-9a-f]+)\t/.exec(entry)?.[1];
  if (!hash) throw new Error(`Expected a regular committed file at ${path}.`);
  const bytes = git(root, ["cat-file", "blob", hash]);
  if (bytes.length > 65536 || bytes.includes(0))
    throw new Error(`Unsupported source size or encoding at ${path}.`);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function prepareTypeScriptScope(
  repository: string,
  commit: string,
  paths: string[],
): TypeScriptImplementationScope {
  const root = realpathSync(repository);
  const preliminary = TypeScriptImplementationScopeSchema.parse({
    kind: "pnpm-typescript",
    schemaVersion: "1.0",
    baseCommit: commit,
    packageName: "@omi/placeholder",
    writable: paths,
    tests: ["build", "typecheck", "test"],
  });
  if (
    new Set(paths.map((path) => path.toLowerCase())).size !== paths.length ||
    paths.some(
      (path) =>
        path.split("/").includes("node_modules") ||
        /\.(?:config|test|spec|d)\.[cm]?tsx?$/i.test(path),
    )
  )
    throw new Error(
      "Approve distinct TypeScript implementation files. Tests and configuration are read-only.",
    );
  const packagePath = paths[0].split("/").slice(0, 2).join("/");
  if (paths.some((path) => !path.startsWith(packagePath + "/src/")))
    throw new Error(
      "Approve TypeScript changes in one workspace package at a time.",
    );
  if (
    realpathSync(
      git(root, ["rev-parse", "--show-toplevel"]).toString().trim(),
    ) !== root ||
    git(root, ["rev-parse", "HEAD"]).toString().trim() !== commit
  )
    throw new Error(
      "The requested checkout or Git HEAD differs from the approved baseline.",
    );
  const manifest = JSON.parse(readCommitted(root, commit, "package.json"));
  if (
    manifest.name !== "omi-engineering-memory" ||
    !/^pnpm@\d+\.\d+\.\d+$/.test(manifest.packageManager)
  )
    throw new Error(
      "TypeScript execution requires Omi’s pinned pnpm workspace.",
    );
  readCommitted(root, commit, "pnpm-workspace.yaml");
  git(root, ["cat-file", "-e", commit + ":pnpm-lock.yaml"]);
  const pkg = JSON.parse(
    readCommitted(root, commit, packagePath + "/package.json"),
  );
  if (
    preliminary.tests.some(
      (script) => typeof pkg.scripts?.[script] !== "string",
    )
  )
    throw new Error(
      "The approved package must define build, typecheck, and test scripts.",
    );
  readTypeScriptBaseline(root, preliminary);
  return TypeScriptImplementationScopeSchema.parse({
    ...preliminary,
    packageName: pkg.name,
  });
}

export function readTypeScriptBaseline(
  repository: string,
  scope: TypeScriptImplementationScope,
) {
  return scope.writable.map((path) => ({
    path,
    source: readCommitted(repository, scope.baseCommit, path),
    writable: true,
  }));
}

export async function verifyTypeScriptEdits({
  repository,
  scope,
  edits,
  workspacePrefix,
  signal,
  onEdit,
  onCheck,
}: {
  repository: string;
  scope: TypeScriptImplementationScope;
  edits: readonly { path: string; source: string }[];
  workspacePrefix: string;
  signal: AbortSignal;
  onEdit: (path: string) => void;
  onCheck: (label: string, detail?: string) => void;
}): Promise<ImplementationReport> {
  const actual = prepareTypeScriptScope(
    repository,
    scope.baseCommit,
    scope.writable,
  );
  if (
    actual.packageName !== scope.packageName ||
    !edits.length ||
    new Set(edits.map((edit) => edit.path)).size !== edits.length ||
    edits.some(
      ({ path, source }) =>
        !scope.writable.includes(path) ||
        Buffer.byteLength(source) > 65536 ||
        source.includes("\0"),
    )
  )
    throw new Error(
      "The model returned an empty, duplicate, oversized or unauthorized edit.",
    );
  const root = await realpath(repository);
  const scratch = await mkdtemp(workspacePrefix);
  let retained = false;
  try {
    signal.throwIfAborted();
    git(dirname(scratch), [
      "clone",
      "--quiet",
      "--no-hardlinks",
      "--no-checkout",
      "--",
      root,
      scratch,
    ]);
    git(scratch, ["checkout", "--quiet", "--detach", scope.baseCommit]);
    for (const { path, source } of edits) {
      signal.throwIfAborted();
      const target = resolve(scratch, path);
      if ((await realpath(target)).toLowerCase() !== target.toLowerCase())
        throw new Error(
          "The writable module does not resolve to the approved path.",
        );
      await writeFile(target, source, "utf8");
    }
    const changed = git(scratch, ["diff", "--name-only", "-z", "HEAD"])
      .toString()
      .split("\0")
      .filter(Boolean);
    if (
      !changed.length ||
      changed.some((path) => !scope.writable.includes(path))
    )
      throw new Error("The checkout contains no approved source changes.");
    for (const path of changed) onEdit(path);
    const diff = git(scratch, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "HEAD",
    ]).toString();
    if (diff.length > 131072)
      throw new Error("The diff exceeds the execution report limit.");
    const numstat = git(scratch, ["diff", "--numstat", "HEAD"]).toString();
    let addedLines = 0,
      removedLines = 0;
    for (const row of numstat.trim().split("\n")) {
      const [plus, minus] = row.split("\t");
      addedLines += Number(plus) || 0;
      removedLines += Number(minus) || 0;
    }
    const filter = "--filter=" + scope.packageName;
    const store = join(root, "node_modules", ".pnpm-store");
    const checks: [string, string[]][] = [
      [
        "Install locked dependencies offline",
        [
          filter + "...",
          "install",
          "--offline",
          "--frozen-lockfile",
          "--ignore-scripts",
          "--package-import-method=copy",
          ...(existsSync(store) ? ["--store-dir", store] : []),
        ],
      ],
      [
        "Build package and dependencies",
        [filter + "...", "--workspace-concurrency=1", "run", "build"],
      ],
      ["Typecheck package", [filter, "run", "typecheck"]],
      ["Test package", [filter, "run", "test"]],
    ];
    const tests: ImplementationReport["tests"] = [];
    for (const [test, args] of checks) {
      signal.throwIfAborted();
      onCheck(test);
      const result = await pnpm(scratch, args, signal);
      tests.push({ test, ...result });
      onCheck(test, result.detail.slice(0, 650));
      if (!result.passed) break;
    }
    // Verification may generate build artifacts. Never retain a checkout with modified source outside the approval.
    if (
      git(scratch, [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "HEAD",
      ]).toString() !== diff
    )
      throw new Error(
        "Verification changed tracked files beyond the recorded source diff.",
      );
    retained = tests.every((test) => test.passed);
    return {
      workspacePath: retained ? scratch : null,
      baseline: retained ? scope.baseCommit : null,
      changed,
      diff,
      addedLines,
      removedLines,
      tests,
    };
  } finally {
    if (!retained)
      await rm(scratch, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 150,
      });
  }
}

function pnpm(
  cwd: string,
  args: string[],
  signal: AbortSignal,
): Promise<{ passed: boolean; detail: string }> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|USERPROFILE|APPDATA|LOCALAPPDATA|HOME|HOMEDRIVE|HOMEPATH)$/i.test(
        key,
      ),
    ),
  );
  Object.assign(env, {
    CI: "true",
    COREPACK_ENABLE_NETWORK: "0",
    npm_config_offline: "true",
  });
  // Package filters are schema-validated. Quote every argument, including the host-local pnpm store.
  const windows = process.platform === "win32";
  if (windows && args.some((arg) => /["%\r\n]/.test(arg)))
    throw new Error("Unsupported pnpm argument on Windows.");
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(
      windows ? (process.env.ComSpec ?? "cmd.exe") : "corepack",
      windows
        ? [
            "/d",
            "/s",
            "/c",
            "corepack pnpm " + args.map((arg) => `"${arg}"`).join(" "),
          ]
        : ["pnpm", ...args],
      {
        cwd,
        env,
        windowsHide: true,
        windowsVerbatimArguments: windows,
        detached: !windows,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const abort = () => {
      if (!child.pid) return;
      if (windows)
        execFile(
          "taskkill.exe",
          ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true },
          () => undefined,
        );
      else
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          /* Already exited. */
        }
    };
    signal.addEventListener("abort", abort, { once: true });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data) => {
        output = (output + data.toString()).slice(-6000);
      });
    child.once("error", (error) => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
    child.once("close", (code) => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(signal.reason);
      else
        resolve({
          passed: code === 0,
          detail:
            code === 0
              ? "Passed"
              : output.trim() || `Exited with code ${code}.`,
        });
    });
  });
}
