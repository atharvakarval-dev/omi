import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { preparePatchReview, runApprovedPatch } from "./patch-runner";
import { prepareTypeScriptScope } from "./typescript-runner";

let repo: string;
function git(...args: string[]) {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
  });
}
function plan() {
  return {
    schemaVersion: "1.0",
    baseCommit: git("rev-parse", "HEAD").trim(),
    modules: ["sum.js", "sum.test.js"],
    writable: ["sum.js"],
    tests: ["sum.test.js"],
    patch:
      "diff --git a/sum.js b/sum.js\n--- a/sum.js\n+++ b/sum.js\n@@ -1 +1 @@\n-export const sum = (a,b) => a-b;\n+export const sum = (a,b) => a+b;\n",
  };
}
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "omi-e2e-"));
  git("init", "--quiet", "--template=");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(repo, "sum.js"), "export const sum = (a,b) => a-b;\n");
  writeFileSync(
    join(repo, "sum.test.js"),
    "import {sum} from './sum.js'; export function test(){return typeof process==='undefined' && typeof fetch==='undefined' && sum(2,3)===5;}\n",
  );
  git("add", ".");
  git(
    "-c",
    "user.name=Omi",
    "-c",
    "user.email=test@localhost",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  );
  writeFileSync(join(repo, "sum.js"), "uncommitted user work");
});
it("approves only existing TypeScript source in one pnpm workspace package", async () => {
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(repo, "packages", "sample", "src"), { recursive: true });
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({
      name: "omi-engineering-memory",
      packageManager: "pnpm@12.26.0",
    }),
  );
  writeFileSync(
    join(repo, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n",
  );
  writeFileSync(join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(
    join(repo, "packages", "sample", "package.json"),
    JSON.stringify({
      name: "@omi/sample",
      scripts: { build: "tsc", test: "vitest run", typecheck: "tsc --noEmit" },
    }),
  );
  writeFileSync(
    join(repo, "packages", "sample", "src", "greeting.ts"),
    'export const greeting: string = "Hello World";\n',
  );
  git(
    "add",
    "packages",
    "package.json",
    "pnpm-workspace.yaml",
    "pnpm-lock.yaml",
  );
  git(
    "-c",
    "user.name=Omi",
    "-c",
    "user.email=test@localhost",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "typescript workspace",
  );
  const commit = git("rev-parse", "HEAD").trim();
  expect(
    prepareTypeScriptScope(repo, commit, ["packages/sample/src/greeting.ts"]),
  ).toMatchObject({
    kind: "pnpm-typescript",
    packageName: "@omi/sample",
    tests: ["build", "typecheck", "test"],
  });
  expect(() =>
    prepareTypeScriptScope(repo, commit, [
      "packages/sample/src/../package.json",
    ]),
  ).toThrow();
}, 30_000);
afterEach(() => rmSync(repo, { recursive: true, force: true, maxRetries: 4 }));
it("applies the exact approved diff to committed blobs and tests it without touching dirty work", async () => {
  const input = plan();
  const report = await runApprovedPatch(
    repo,
    input,
    preparePatchReview(repo, input).digest,
  );
  expect(report.passed).toBe(true);
  expect(report.changed).toEqual(["sum.js"]);
  expect(report.diff).toContain("+export const sum = (a,b) => a+b;");
  expect(readFileSync(join(repo, "sum.js"), "utf8")).toBe(
    "uncommitted user work",
  );
  expect(git("diff", "--cached")).toBe("");
}, 30_000);
it("rejects changed approval, changed scope and stale HEAD", async () => {
  const input = plan();
  const { digest } = preparePatchReview(repo, input);
  const changed = { ...input, patch: input.patch.replace("a+b", "a*b") };
  await expect(runApprovedPatch(repo, changed, digest)).rejects.toThrow(
    "Approval",
  );
  const outside = {
    ...input,
    patch: input.patch
      .replaceAll("sum.js", "extra.js")
      .replace(
        "@@ -1 +1 @@\n-export const sum = (a,b) => a-b;",
        "@@ -0,0 +1 @@",
      )
      .replace("--- a/extra.js", "new file mode 100644\n--- /dev/null"),
  };
  await expect(
    runApprovedPatch(repo, outside, preparePatchReview(repo, outside).digest),
  ).rejects.toThrow("outside the approved write scope");
  git(
    "-c",
    "user.name=Omi",
    "-c",
    "user.email=test@localhost",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "next",
  );
  await expect(runApprovedPatch(repo, input, digest)).rejects.toThrow("HEAD");
}, 30_000);
it("rejects imports outside the selected module set", async () => {
  writeFileSync(
    join(repo, "escape.test.js"),
    "import { readFileSync } from 'node:fs'; export function test() { return typeof readFileSync === 'function'; }\n",
  );
  git("add", "escape.test.js");
  git(
    "-c",
    "user.name=Omi",
    "-c",
    "user.email=test@localhost",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "add unapproved module import fixture",
  );
  const input = plan();
  input.modules.push("escape.test.js");
  input.tests.push("escape.test.js");
  const report = await runApprovedPatch(
    repo,
    input,
    preparePatchReview(repo, input).digest,
  );
  expect(report.passed).toBe(false);
  expect(report.tests.map((result) => result.passed)).toEqual([true, false]);
}, 30_000);
it.each(["a*b", "(()=>{while(true){}})()", "globalThis.process.exit()"])(
  "retains the diff when verification fails for %s",
  async (expr) => {
    const input = plan();
    input.patch = input.patch.replace("a+b", expr);
    const report = await runApprovedPatch(
      repo,
      input,
      preparePatchReview(repo, input).digest,
    );
    expect(report.passed).toBe(false);
    expect(report.diff).toContain(expr);
  },
  30_000,
);
