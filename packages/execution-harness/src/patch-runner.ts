import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { PatchReviewPlanSchema, type PatchReviewPlan } from "@omi/contracts";
import variant from "@jitl/quickjs-singlefile-cjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";

const quickJsEngine = newQuickJSWASMModuleFromVariant(variant);

// No inherited Git index, object directory, external diff or configuration overrides.
function git(cwd: string, args: string[], input?: Buffer | string): Buffer {
  const binary = process.platform === "win32" ? "git.exe" : "git";
  const gitPath = (process.env.PATH ?? "")
    .split(delimiter)
    .filter(isAbsolute)
    .map((directory) => join(directory, binary))
    .find((candidate) =>
      statSync(candidate, { throwIfNoEntry: false })?.isFile(),
    );
  if (!gitPath) throw new Error("Git is unavailable on the system PATH.");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.toUpperCase().startsWith("GIT_"),
    ),
  );
  return execFileSync(
    gitPath,
    ["--no-replace-objects", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd,
      input,
      env: {
        ...env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_ALLOW_PROTOCOL: "",
      },
      timeout: 10000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
}

export function preparePatchReview(repository: string, rawPlan: unknown) {
  const plan = PatchReviewPlanSchema.parse(rawPlan);
  if (/^GIT binary patch\r?$/m.test(plan.patch) || plan.patch.includes("\0"))
    throw new Error("Expected a text patch.");
  const root = realpathSync(repository);
  if (
    realpathSync(
      git(root, ["rev-parse", "--show-toplevel"]).toString().trim(),
    ) !== root
  )
    throw new Error("Select the repository root.");
  if (git(root, ["rev-parse", "HEAD"]).toString().trim() !== plan.baseCommit)
    throw new Error("Repository HEAD differs from the plan's base commit.");
  const modules = new Set(plan.modules);
  if (
    new Set(plan.modules.map((p) => p.toLowerCase())).size !==
      plan.modules.length ||
    [...plan.tests, ...plan.writable].some((path) => !modules.has(path)) ||
    plan.tests.some((path) => plan.writable.includes(path))
  )
    throw new Error(
      "Use distinct module paths and keep test entry points outside the write scope.",
    );
  const digest = createHash("sha256")
    .update(JSON.stringify([root, plan]))
    .digest("hex");
  return { root, plan, digest };
}

function snapshot(root: string, scratch: string, plan: PatchReviewPlan) {
  git(scratch, ["init", "--quiet", "--template="]);
  for (const path of plan.modules) {
    const entry = git(root, [
      "ls-tree",
      plan.baseCommit,
      "--",
      path,
    ]).toString();
    const match = /^100644 blob ([0-9a-f]+)\t/.exec(entry);
    if (!match)
      throw new Error(
        "Expected an existing regular JavaScript module: " + path,
      );
    const bytes = git(root, ["cat-file", "blob", match[1]!]);
    if (bytes.length > 65536 || bytes.includes(0))
      throw new Error("Module exceeds the runner's text limits: " + path);
    const blob = git(scratch, ["hash-object", "-w", "--stdin"], bytes)
      .toString()
      .trim();
    git(scratch, [
      "update-index",
      "--add",
      "--cacheinfo",
      `100644,${blob},${path}`,
    ]);
  }
  return git(scratch, ["write-tree"]).toString().trim();
}

async function checkModules(
  files: Map<string, string>,
  tests: readonly string[],
) {
  const engine = await quickJsEngine;
  const results = [];
  for (const test of tests) {
    const runtime = engine.newRuntime();
    runtime.setMemoryLimit(16 * 1024 * 1024);
    runtime.setMaxStackSize(256 * 1024);
    let deadline = Number.POSITIVE_INFINITY;
    runtime.setInterruptHandler(() => performance.now() >= deadline);
    runtime.setModuleLoader((name) => {
      const source = files.get(name);
      if (source === undefined) throw new Error("Unapproved module");
      return source;
    });
    const context = runtime.newContext();
    try {
      // The entry must synchronously return true. Rejected, pending and async checks fail closed.
      deadline = performance.now() + 1500;
      const result = context.evalCode(
        `import { test } from ${JSON.stringify("./" + test)}; export const passed = test() === true;`,
        "omi:check",
        { type: "module" },
      );
      if (result.error) {
        result.error.dispose();
        results.push({
          test,
          passed: false,
          detail: "Module loading or test execution failed.",
        });
      } else {
        const handle = context.getProp(result.value, "passed");
        const passed = context.eq(handle, context.true);
        handle.dispose();
        result.value.dispose();
        results.push({
          test,
          passed,
          detail: passed ? "Passed" : "Expected a synchronous true result.",
        });
      }
    } finally {
      context.dispose();
      runtime.dispose();
    }
  }
  return results;
}

export async function runApprovedPatch(
  repository: string,
  rawPlan: unknown,
  approval: string,
) {
  const { root, plan, digest } = preparePatchReview(repository, rawPlan);
  if (approval !== digest)
    throw new Error("Approval must match this repository and exact plan.");
  const scratch = mkdtempSync(join(tmpdir(), "omi-patch-"));
  try {
    const base = snapshot(root, scratch, plan);
    git(scratch, ["apply", "--cached", "--whitespace=nowarn", "-"], plan.patch);
    const diffArgs = [
      "diff",
      "--cached",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
    ];
    const changed = git(scratch, [...diffArgs, "--name-only", "-z", base])
      .toString()
      .split("\0")
      .filter(Boolean);
    if (
      !changed.length ||
      changed.some((path) => !plan.writable.includes(path))
    )
      throw new Error(
        "Patch changes files outside the approved write scope or has no changes.",
      );
    const files = new Map<string, string>();
    for (const path of plan.modules) {
      if (
        !git(scratch, ["ls-files", "--stage", "--", path])
          .toString()
          .startsWith("100644 ")
      )
        throw new Error(
          "Removing files or changing their mode requires a different plan.",
        );
      const bytes = git(scratch, ["show", ":" + path]);
      if (bytes.length > 65536 || bytes.includes(0))
        throw new Error("Patched module exceeds text limits.");
      files.set(path, new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    }
    const diff = git(scratch, [...diffArgs, base]).toString();
    const tests = await checkModules(files, plan.tests);
    return {
      schemaVersion: "1.0",
      digest,
      baseCommit: plan.baseCommit,
      changed,
      tests,
      diff,
      passed: tests.every((item) => item.passed),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}
