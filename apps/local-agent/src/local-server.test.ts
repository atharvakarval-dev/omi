import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  EngineeringNotesPageSchema,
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
