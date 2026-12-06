import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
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
    await rm(root, { recursive: true, force: true });
    root = "";
  }
});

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
