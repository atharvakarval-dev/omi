import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { RepositoryEngine } from "@omi/repository-engine";
import { ContextEngine } from "./retrieval";

it("retrieves file, symbol and endpoint evidence from local snapshots", async () => {
  const root = await mkdtemp(join(tmpdir(), "omi-context-"));
  const engine = new RepositoryEngine({ databasePath: ":memory:" });
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { express: "*" } }));
    await writeFile(join(root, "src", "server.ts"), `import express from "express"; const app=express(); export function getUsers(){ return [] } app.get("/users", getUsers);`);
    const repo = await engine.registerRepository(root); const indexed = await engine.indexRepository(repo.repositoryId);
    const result = new ContextEngine(engine.getDatabase()).retrieve({ schemaVersion: "1.0", repositoryIds: [repo.repositoryId], query: "GET /users" });
    expect(result.matches.some((item) => item.kind === "endpoint" && item.snapshotId === indexed.snapshotId && item.relativePath === "src/server.ts")).toBe(true);
  } finally { engine.close(); await rm(root, { recursive: true, force: true }); }
});
