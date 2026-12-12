import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(
  new URL("../../apps/local-agent/dist/omi-agent.cjs", import.meta.url),
);
const repo = mkdtempSync(join(tmpdir(), "omi-review-cli-"));
const run = (program, args) =>
  execFileSync(program, args, {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
  });
try {
  run("git", ["init", "--quiet", "--template="]);
  run("git", ["config", "core.autocrlf", "false"]);
  const before = "export const sum = (a, b) => a - b;\n";
  const after = "export const sum = (a, b) => a + b;\n";
  writeFileSync(join(repo, "sum.js"), before);
  writeFileSync(
    join(repo, "sum.test.js"),
    "import {sum} from './sum.js'; export function test() { return sum(2, 3) === 5; }\n",
  );
  run("git", ["add", "."]);
  run("git", [
    "-c",
    "user.name=Omi",
    "-c",
    "user.email=test@localhost",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  ]);
  writeFileSync(join(repo, "sum.js"), after);
  const patch = run("git", ["diff", "--no-ext-diff", "--no-textconv"]);
  const manifest = {
    schemaVersion: "1.0",
    baseCommit: run("git", ["rev-parse", "HEAD"]).trim(),
    modules: ["sum.js", "sum.test.js"],
    writable: ["sum.js"],
    tests: ["sum.test.js"],
    patch,
  };
  writeFileSync(join(repo, "plan.json"), JSON.stringify(manifest));
  writeFileSync(join(repo, "sum.js"), "uncommitted user edit");
  const args = [cli, "review-patch", repo, "plan.json"];
  const { digest } = JSON.parse(run(process.execPath, args));
  const result = JSON.parse(
    run(process.execPath, [...args, "--approve", digest]),
  );
  assert.equal(result.passed, true);
  assert.equal(result.diff, patch);
  assert.deepEqual(result.changed, ["sum.js"]);
  assert.equal(
    readFileSync(join(repo, "sum.js"), "utf8"),
    "uncommitted user edit",
  );
  assert.equal(run("git", ["diff", "--cached"]), "");
  console.log(result.tests, result.diff);
} finally {
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
}
