import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { MockProvider } from "@omi/ai-providers";
import { ResourceScheduler } from "@omi/model-runtime";
import { RepositoryEngine } from "@omi/repository-engine";
import {
  EngineeringNotesPageSchema,
  AssistantJobSchema,
  AssistantPatchPreviewSchema,
  ImplementationApprovalPreviewSchema,
  ImplementationExecutionSchema,
  ImplementationExecutionPageSchema,
  type EngineeringNote,
} from "@omi/contracts";
import { afterEach, expect, it } from "vitest";
import { startLocalAgentServer, type RunningLocalAgent } from "./local-server";

let root = "";
let running: RunningLocalAgent | undefined;
afterEach(async () => {
  if (running) {
    await running.close();
    running = undefined;
  }
  if (root) {
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 150,
    });
    root = "";
  }
});

it("completes a greeting through the assistant API without a repository or model", async () => {
  root = await mkdtemp(join(tmpdir(), "omi-assistant-"));
  running = await startLocalAgentServer({
    port: 0,
    token: "assistant-token-".repeat(8),
    databasePath: join(root, "agent.sqlite"),
  });
  const url = `http://127.0.0.1:${running.port}/api/v2/intelligence/jobs`;
  const headers = {
    Authorization: "Bearer " + running.token,
    "Content-Type": "application/json",
  };
  const submitted = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      schemaVersion: "2.0",
      message: "Good morning, Omi!",
    }),
  });
  expect(submitted.status).toBe(202);
  const { id } = await submitted.json();
  await expect
    .poll(async () => {
      const response = await fetch(url + "/" + id, { headers });
      return response.json();
    })
    .toMatchObject({
      schemaVersion: "2.0",
      state: "completed",
      response: { kind: "conversation", text: expect.any(String) },
      execution: { intent: "CONVERSATION", retrieval: "none", tier: 0 },
    });
  const legacy = await fetch(url.replace("/v2/", "/v1/") + "/" + id, {
    headers,
  });
  expect(legacy.status).toBe(404);
});

it("runs an explicitly approved assistant patch in isolation and preserves dirty files", async () => {
  root = await mkdtemp(join(tmpdir(), "omi-assistant-patch-"));
  const repo = join(root, "repo");
  await mkdir(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      windowsHide: true,
    });
  git("init", "--quiet", "--template=");
  git("config", "core.autocrlf", "false");
  await writeFile(join(repo, "sum.js"), "export const sum = (a,b) => a-b;\n");
  await writeFile(
    join(repo, "sum.test.js"),
    "import {sum} from './sum.js'; export function test(){return sum(2,3)===5;}\n",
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
  await writeFile(join(repo, "sum.js"), "uncommitted user work");
  const plan = {
    schemaVersion: "1.0",
    baseCommit: git("rev-parse", "HEAD").trim(),
    modules: ["sum.js", "sum.test.js"],
    writable: ["sum.js"],
    tests: ["sum.test.js"],
    patch:
      "diff --git a/sum.js b/sum.js\n--- a/sum.js\n+++ b/sum.js\n@@ -1 +1 @@\n-export const sum = (a,b) => a-b;\n+export const sum = (a,b) => a+b;\n",
  };
  const databasePath = join(root, "agent.sqlite");
  running = await startLocalAgentServer({
    port: 0,
    token: "approved-test-".repeat(8),
    databasePath,
  });
  const db = new DatabaseSync(databasePath);
  const repositoryId = randomUUID();
  db.prepare(
    "INSERT INTO repositories(id,root_path,name,created_at) VALUES(?,?,?,?)",
  ).run(repositoryId, repo, "fixture", new Date().toISOString());
  db.close();
  const url = `http://127.0.0.1:${running.port}/api/v2/intelligence`;
  const headers = {
    Authorization: "Bearer " + running.token,
    "Content-Type": "application/json",
  };
  const post = (route: string, data: object) =>
    fetch(url + route, { method: "POST", headers, body: JSON.stringify(data) });
  const read = async (id: string) =>
    AssistantJobSchema.parse(
      await (await fetch(url + "/jobs/" + id, { headers })).json(),
    );
  const request = {
    schemaVersion: "2.0",
    message: "Fix this function",
    repositoryIds: [repositoryId],
  };
  const pending = AssistantJobSchema.parse(
    await (
      await post("/jobs", { ...request, message: "Run the checks" })
    ).json(),
  );
  await expect
    .poll(() => read(pending.id))
    .toMatchObject({ response: { kind: "execution_required" } });
  const preview = AssistantPatchPreviewSchema.parse(
    await (
      await post("/patch-preview", { schemaVersion: "2.0", repositoryId, plan })
    ).json(),
  );
  const rejected = AssistantJobSchema.parse(
    await (
      await post("/jobs", {
        ...request,
        approvedPatch: { plan, digest: "0".repeat(64) },
      })
    ).json(),
  );
  await expect
    .poll(() => read(rejected.id), { timeout: 15_000 })
    .toMatchObject({
      state: "failed",
      error: expect.stringContaining("Approval"),
    });
  const approved = AssistantJobSchema.parse(
    await (
      await post("/jobs", {
        ...request,
        approvedPatch: { plan, digest: preview.digest },
      })
    ).json(),
  );
  await expect
    .poll(() => read(approved.id), { timeout: 20_000 })
    .toMatchObject({
      state: "completed",
      response: { kind: "execution_result", passed: true, changed: ["sum.js"] },
    });
  expect(await readFile(join(repo, "sum.js"), "utf8")).toBe(
    "uncommitted user work",
  );
  expect(git("diff", "--cached")).toBe("");
}, 40_000);

it("binds to loopback and requires the local bearer token", async () => {
  root = await mkdtemp(join(tmpdir(), "omi-local-api-"));
  const databasePath = join(root, "agent.sqlite");
  running = await startLocalAgentServer({
    port: 0,
    token: "test-token-".repeat(8),
    databasePath,
    origins: ["http://127.0.0.1:5173"],
  });
  const base = `http://127.0.0.1:${running.port}`;
  const denied = await fetch(base + "/api/v1/health");
  expect(denied.status).toBe(401);
  const accepted = await fetch(base + "/api/v1/health", {
    headers: { Authorization: "Bearer " + running.token },
  });
  expect(accepted.status).toBe(200);
  const rejectedOrigin = await fetch(base + "/api/v1/health", {
    headers: {
      Authorization: "Bearer " + running.token,
      Origin: "https://attacker.invalid",
    },
  });
  expect(rejectedOrigin.status).toBe(403);
});

it("authenticates approval-to-execution requests and rejects missing plans", async () => {
  root = await mkdtemp(join(tmpdir(), "omi-plan-approval-"));
  running = await startLocalAgentServer({
    port: 0,
    databasePath: join(root, "agent.sqlite"),
  });
  const url = `http://127.0.0.1:${running.port}/api/v2/implementation-executions/preview`;
  const body = JSON.stringify({
    schemaVersion: "2.0",
    jobId: randomUUID(),
    noteId: randomUUID(),
    planText: "Change greeting",
  });
  const post = (token?: string) =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body,
    });
  expect((await post()).status).toBe(401);
  const missing = await post(running.token);
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({
    error: "The completed implementation plan was not found.",
  });
});

it("generates, approves and verifies a greeting change through the durable worker", async () => {
  root = await mkdtemp(join(tmpdir(), "omi-durable-execution-"));
  const repo = join(root, "repo");
  await mkdir(repo);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  const before = 'export function greeting() { return "Hello World"; }\n';
  const after = 'export function greeting() { return "Hello Omi"; }\n';
  git(repo, "init", "--quiet", "--template=");
  git(repo, "config", "core.autocrlf", "false");
  await writeFile(join(repo, "greeting.js"), before);
  await writeFile(
    join(repo, "greeting.test.js"),
    'import { greeting } from "./greeting.js"; export function test() { return greeting() === "Hello Omi"; }\n',
  );
  git(repo, "add", ".");
  git(
    repo,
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
  const databasePath = join(root, "repository-index.sqlite");
  const repositories = new RepositoryEngine({ databasePath });
  const { repositoryId } = await repositories.registerRepository(repo);
  await repositories.indexRepository(repositoryId);
  repositories.close();
  await writeFile(
    join(repo, "greeting.js"),
    before + "// uncommitted user work\n",
  );
  let holdExecution = false;
  let replacement = after;
  const provider = new MockProvider(
    (request) => {
      const prompt = JSON.parse(request.prompt);
      if (prompt.discussion)
        return {
          requirements: [
            {
              id: "greeting",
              title: "Update greeting",
              description: "Return Hello Omi.",
              searchTerms: ["greeting"],
            },
          ],
        };
      if (prompt.requirement) {
        const evidence = prompt.evidence.find(
          (item: { relativePath: string }) =>
            item.relativePath === "greeting.js",
        );
        if (!evidence)
          throw new Error(
            "The fixture must be retrieved from the real local index.",
          );
        return {
          summary: "Update the greeting function.",
          changes: [
            {
              repositoryId,
              snapshotId: evidence.snapshotId,
              filePath: "greeting.js",
              operation: "modify",
              description: "Return Hello Omi.",
              expectedImpact: "Updates the greeting.",
              evidenceIds: [evidence.id],
              verification: "verified",
            },
          ],
          unresolvedQuestions: [],
        };
      }
      if (holdExecution) {
        return new Promise((_, reject) => {
          if (request.signal?.aborted) reject(request.signal.reason);
          else
            request.signal?.addEventListener(
              "abort",
              () => reject(request.signal?.reason),
              { once: true },
            );
        });
      }
      return { edits: [{ path: "greeting.js", source: replacement }] };
    },
    [
      {
        id: "qwen3.5:2b",
        providerId: "mock",
        displayName: "Fixture model",
        local: true,
        supportsStructuredOutput: true,
        supportsVision: false,
      },
    ],
  );
  const GB = 1024 ** 3;
  let freeBytes = 16 * GB;
  const hardwareProfiler = async () => ({
    platform: process.platform,
    architecture: process.arch,
    logicalCores: 8,
    cpuModel: "Fixture",
    totalMemoryBytes: 16 * GB,
    availableMemoryBytes: 16 * GB,
    gpus: [],
    capturedAt: new Date().toISOString(),
  });
  const start = () =>
    startLocalAgentServer({
      port: 0,
      databasePath,
      inference: {
        provider,
        hardwareProfiler,
        scheduler: new ResourceScheduler({ availableMemory: () => freeBytes }),
      },
    });
  running = await start();
  const call = (route: string, payload?: object) =>
    fetch(`http://127.0.0.1:${running!.port}/api/v2/${route}`, {
      method: payload ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + running!.token,
        "Content-Type": "application/json",
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });
  const base = "implementation-executions/";
  const generateApproval = async () => {
    const analysis = AssistantJobSchema.parse(
      await (
        await call("intelligence/jobs", {
          schemaVersion: "2.0",
          message:
            "Change the exported greeting function to return Hello Omi instead of Hello World.",
          repositoryIds: [repositoryId],
        })
      ).json(),
    );
    const lookupPlan = async () =>
      AssistantJobSchema.parse(
        await (await call("intelligence/jobs/" + analysis.id)).json(),
      );
    await expect
      .poll(lookupPlan, { timeout: 10_000 })
      .toMatchObject({ response: { kind: "implementation_plan" } });
    const plan = (await lookupPlan()).response;
    if (plan?.kind !== "implementation_plan")
      throw new Error("Missing generated plan.");
    const input = {
      schemaVersion: "2.0",
      jobId: analysis.id,
      noteId: plan.notes[0].id,
      planText: "Update greeting.js to return Hello Omi.",
    };
    const preview = ImplementationApprovalPreviewSchema.parse(
      await (await call(base + "preview", input)).json(),
    );
    return { ...input, digest: preview.digest };
  };
  const approval = await generateApproval();
  const responses = await Promise.all([
    call(base + "approve", approval),
    call(base + "approve", approval),
  ]);
  expect(responses.map((response) => response.status)).toEqual([202, 202]);
  const [first, second] = await Promise.all(
    responses.map(async (response) =>
      ImplementationExecutionSchema.parse(await response.json()),
    ),
  );
  expect(first.state).toBe("queued");
  expect(second.id).toBe(first.id);
  const persisted = new DatabaseSync(databasePath);
  expect(
    persisted
      .prepare("SELECT COUNT(*) AS count FROM plan_executions WHERE note_id=?")
      .get(approval.noteId),
  ).toEqual({ count: 1 });
  persisted.close();
  const lookup = async (after = 0) =>
    ImplementationExecutionPageSchema.parse(
      await (await call(base + first.id + "?after=" + after)).json(),
    );
  await expect.poll(lookup, { timeout: 20_000 }).toMatchObject({
    execution: {
      state: "completed",
      report: {
        changed: ["greeting.js"],
        tests: [{ test: "greeting.test.js", passed: true }],
      },
    },
  });
  const result = await lookup();
  const report = result.execution.report!;
  expect(
    await readFile(join(report.workspacePath!, "greeting.js"), "utf8"),
  ).toBe(after);
  expect(
    git(report.workspacePath!, "diff", "--cached", report.baseline!),
  ).toContain(after.trim());
  expect(await readFile(join(repo, "greeting.js"), "utf8")).toBe(
    before + "// uncommitted user work\n",
  );
  expect(result.events.map((event) => event.type)).toEqual(
    expect.arrayContaining([
      "approval.recorded",
      "execution.queued",
      "execution.started",
      "model.ready",
      "file.read",
      "file.modified",
      "verification.started",
      "verification.completed",
      "execution.completed",
    ]),
  );
  expect(
    provider.calls.filter((request) => JSON.parse(request.prompt).writable),
  ).toHaveLength(1);
  const cursor = result.events[2].sequence;
  await running.close();
  running = await start();
  const replay = await lookup(cursor);
  expect(replay.execution.state).toBe("completed");
  expect(replay.events.map((event) => event.sequence)).toEqual(
    result.events.slice(3).map((event) => event.sequence),
  );
  const blockingApproval = await generateApproval();
  freeBytes = 0;
  const blocked = ImplementationExecutionSchema.parse(
    await (await call(base + "approve", blockingApproval)).json(),
  );
  const getBlocked = async () =>
    ImplementationExecutionPageSchema.parse(
      await (await call(base + blocked.id)).json(),
    );
  await expect.poll(getBlocked, { timeout: 10_000 }).toMatchObject({
    execution: {
      state: "blocked",
      error: expect.stringContaining("system reserve"),
    },
  });
  expect(
    (await getBlocked()).events.some((event) => event.type === "file.modified"),
  ).toBe(false);
  freeBytes = 16 * GB;
  expect((await call(base + blocked.id + "/retry", {})).status).toBe(200);
  await expect
    .poll(getBlocked, { timeout: 15_000 })
    .toMatchObject({ execution: { state: "completed" } });

  const cancelApproval = await generateApproval();
  holdExecution = true;
  const pendingStop = ImplementationExecutionSchema.parse(
    await (await call(base + "approve", cancelApproval)).json(),
  );
  const lookupStop = async () =>
    ImplementationExecutionPageSchema.parse(
      await (await call(base + pendingStop.id)).json(),
    );
  await expect
    .poll(lookupStop, { timeout: 10_000 })
    .toMatchObject({ execution: { state: "executing" } });
  expect((await call(base + pendingStop.id + "/cancel", {})).status).toBe(200);
  await expect
    .poll(lookupStop, { timeout: 10_000 })
    .toMatchObject({ execution: { state: "cancelled" } });
  expect(
    (await lookupStop()).events.some((event) => event.type === "file.modified"),
  ).toBe(false);
  holdExecution = false;

  const failingApproval = await generateApproval();
  replacement = after.replace("Hello Omi", "Incorrect greeting");
  const failing = ImplementationExecutionSchema.parse(
    await (await call(base + "approve", failingApproval)).json(),
  );
  const lookupFailure = async () =>
    ImplementationExecutionPageSchema.parse(
      await (await call(base + failing.id)).json(),
    );
  await expect.poll(lookupFailure, { timeout: 15_000 }).toMatchObject({
    execution: {
      state: "failed",
      report: { tests: [{ passed: false }], workspacePath: null },
    },
  });

  const staleApproval = await generateApproval();
  git(
    repo,
    "-c",
    "user.name=Omi",
    "-c",
    "user.email=test@localhost",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "advance after preview",
  );
  const stale = await call(base + "approve", staleApproval);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    error: expect.stringContaining("HEAD"),
  });
}, 45_000);

it("previews repository text locally and rejects traversal, binary and oversized files", async () => {
  root = await mkdtemp(join(tmpdir(), "omi-preview-"));
  const repositoryRoot = join(root, "repo");
  await mkdir(repositoryRoot);
  await writeFile(
    join(repositoryRoot, "hello.ts"),
    "export const answer = 42;\n",
  );
  await writeFile(join(repositoryRoot, "binary.dat"), Buffer.from([0, 1, 2]));
  await writeFile(join(repositoryRoot, "large.txt"), "a".repeat(262145));
  const databasePath = join(root, "agent.sqlite");
  running = await startLocalAgentServer({
    port: 0,
    token: "preview-token-".repeat(8),
    databasePath,
  });
  const repositoryId = randomUUID();
  const db = new DatabaseSync(databasePath);
  db.prepare(
    "INSERT INTO repositories(id,root_path,name,created_at) VALUES(?,?,?,?)",
  ).run(repositoryId, repositoryRoot, "repo", new Date().toISOString());
  db.close();
  const preview = (path: string, token = running!.token) =>
    fetch(
      `http://127.0.0.1:${running!.port}/api/v1/repositories/${repositoryId}/explorer/content`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ schemaVersion: "1.0", repositoryId, path }),
      },
    );
  const response = await preview("hello.ts");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    schemaVersion: "1.0",
    path: "hello.ts",
    content: "export const answer = 42;\n",
  });
  expect((await preview("../outside.txt")).status).toBe(400);
  expect((await preview("binary.dat")).status).toBe(415);
  expect((await preview("large.txt")).status).toBe(413);
  expect((await preview("hello.ts", "invalid")).status).toBe(401);
});

it("accepts ordered, schema-validated local session events", async () => {
  root = await mkdtemp(join(tmpdir(), "omi-local-timeline-"));
  const databasePath = join(root, "agent.sqlite");
  running = await startLocalAgentServer({
    port: 0,
    token: "timeline-test-token-".repeat(4),
    databasePath,
  });
  const db = new DatabaseSync(databasePath);
  const sessionId = randomUUID();
  const startedAt = new Date().toISOString();
  db.prepare(
    "INSERT INTO sessions(id,title,started_at,status) VALUES(?,?,?,'recording')",
  ).run(sessionId, "Test", startedAt);
  db.close();
  const base = `http://127.0.0.1:${running.port}`;
  const headers = {
    Authorization: "Bearer " + running.token,
    "Content-Type": "application/json",
  };
  const active = await fetch(base + "/api/v1/sessions/active", { headers });
  expect(
    ((await active.json()) as { session: { id: string } }).session.id,
  ).toBe(sessionId);
  const event = {
    schemaVersion: "1.0",
    id: randomUUID(),
    sessionId,
    source: "ide",
    type: "ide.context.changed",
    occurredAt: new Date().toISOString(),
    sessionOffsetMs: 10,
    sequence: 0,
    payload: { activeFile: "src/App.tsx", isDirty: false },
  };
  expect(
    (
      await fetch(base + `/api/v1/sessions/${sessionId}/events`, {
        method: "POST",
        headers,
        body: JSON.stringify(event),
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await fetch(base + `/api/v1/sessions/${sessionId}/events`, {
        method: "POST",
        headers,
        body: JSON.stringify(event),
      })
    ).status,
  ).toBe(409);
});

it("paginates completed engineering notes behind local authentication", async () => {
  root = await mkdtemp(join(tmpdir(), "omi-local-notes-"));
  const databasePath = join(root, "agent.sqlite");
  running = await startLocalAgentServer({
    port: 0,
    token: "notes-test-token-".repeat(4),
    databasePath,
  });
  const url = `http://127.0.0.1:${running.port}/api/v1/intelligence/notes`;
  const headers = { Authorization: "Bearer " + running.token };
  const notes = Array.from(
    { length: 21 },
    (_, index) =>
      ({
        schemaVersion: "1.0",
        id: randomUUID(),
        requirementId: "requirement-" + index,
        status: "insufficient_context",
        summary: "Example note " + index,
        changes: [],
        evidence: [],
        unresolvedQuestions: [],
        model: null,
        createdAt: new Date(1_700_000_000_000 + index * 1_000).toISOString(),
      }) satisfies EngineeringNote,
  );
  const db = new DatabaseSync(databasePath);
  try {
    const insert = db.prepare(
      "INSERT INTO intelligence_jobs(id,state,request_json,notes_json,created_at,updated_at) VALUES(?,?,'{}',?,?,?)",
    );
    for (const note of notes) {
      insert.run(
        randomUUID(),
        "completed",
        JSON.stringify([note]),
        note.createdAt,
        note.createdAt,
      );
    }
    insert.run(
      randomUUID(),
      "failed",
      JSON.stringify([notes[0]]),
      notes[0]!.createdAt,
      notes[0]!.createdAt,
    );
  } finally {
    db.close();
  }
  expect((await fetch(url)).status).toBe(401);
  expect((await fetch(url + "?offset=-1", { headers })).status).toBe(400);
  const page = EngineeringNotesPageSchema.parse(
    await (await fetch(url, { headers })).json(),
  );
  expect(page.notes).toEqual(notes.slice(1).reverse());
  expect(page.nextOffset).toBe(20);
  const last = EngineeringNotesPageSchema.parse(
    await (await fetch(url + "?offset=20", { headers })).json(),
  );
  expect(last.notes).toEqual([notes[0]]);
  expect(last.nextOffset).toBeNull();
});

it("indexes a user-selected local folder and returns it in repository status", async () => {
  root = await mkdtemp(join(tmpdir(), "omi-local-repository-"));
  const projectRoot = join(root, "sample-app");
  await mkdir(join(projectRoot, "src"), { recursive: true });
  await writeFile(
    join(projectRoot, "package.json"),
    JSON.stringify({ name: "sample-app", dependencies: { react: "*" } }),
  );
  await writeFile(
    join(projectRoot, "src", "App.tsx"),
    "export function App() { return <main>hello</main>; }\n",
  );
  const databasePath = join(root, "agent.sqlite");
  running = await startLocalAgentServer({
    port: 0,
    token: "repository-test-token-".repeat(3),
    databasePath,
  });
  const base = `http://127.0.0.1:${running.port}`;
  const headers = {
    Authorization: "Bearer " + running.token,
    "Content-Type": "application/json",
  };

  const indexed = await fetch(base + "/api/v1/repositories/index", {
    method: "POST",
    headers,
    body: JSON.stringify({ rootPath: projectRoot }),
  });
  expect(indexed.status).toBe(200);
  const result = (await indexed.json()) as {
    repositoryId: string;
    rootPath: string;
    snapshotId: string;
    stats: { fileCount: number; symbolCount: number };
  };
  expect(result.rootPath).toBe(projectRoot);
  expect(result.snapshotId).toBeTruthy();
  expect(result.stats.fileCount).toBeGreaterThanOrEqual(1);
  expect(result.stats.symbolCount).toBeGreaterThanOrEqual(1);

  const listed = await fetch(base + "/api/v1/repositories", { headers });
  expect(listed.status).toBe(200);
  const repositories = (await listed.json()) as {
    repositories: {
      repositoryId: string;
      rootPath: string;
      snapshotId?: string;
      stats?: { fileCount: number };
    }[];
  };
  expect(repositories.repositories).toContainEqual(
    expect.objectContaining({
      repositoryId: result.repositoryId,
      rootPath: projectRoot,
      snapshotId: result.snapshotId,
      stats: expect.objectContaining({ fileCount: result.stats.fileCount }),
    }),
  );
});
