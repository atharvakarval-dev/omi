import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { RepositoryEngine } from "@omi/repository-engine";
import { ContextEngine } from "./retrieval";

it("retrieves local evidence and matches frontend calls to backend endpoints across repositories", async () => {
  const root = await mkdtemp(join(tmpdir(), "omi-context-react-"));
  const serverRoot = await mkdtemp(join(tmpdir(), "omi-context-server-"));
  const engine = new RepositoryEngine({ databasePath: ":memory:" });
  try {
    await mkdir(join(root, "src"));
    await mkdir(join(serverRoot, "src"));
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ dependencies: { react: "*" } }),
    );
    await writeFile(
      join(serverRoot, "package.json"),
      JSON.stringify({ dependencies: { express: "*" } }),
    );
    await writeFile(
      join(root, "src", "api.ts"),
      `export function loadUsers(){ return fetch("/users") }`,
    );
    await writeFile(
      join(serverRoot, "src", "server.ts"),
      `import express from "express"; const app=express(); app.get("/users", (_req,res)=>res.send([]));`,
    );
    const frontend = await engine.registerRepository(root);
    const backend = await engine.registerRepository(serverRoot);
    const indexed = await engine.indexRepository(backend.repositoryId);
    await engine.indexRepository(frontend.repositoryId);
    const result = new ContextEngine(engine.getDatabase()).retrieve({
      schemaVersion: "1.0",
      repositoryIds: [frontend.repositoryId, backend.repositoryId],
      query: "GET /users",
    });
    expect(
      result.matches.some(
        (item) =>
          item.kind === "endpoint" &&
          item.snapshotId === indexed.snapshotId &&
          item.relativePath === "src/server.ts",
      ),
    ).toBe(true);
    expect(
      result.matches.some(
        (item) =>
          item.kind === "relationship" &&
          item.relation === "calls-endpoint" &&
          item.confidence === "verified",
      ),
    ).toBe(true);
  } finally {
    engine.close();
    await rm(root, { recursive: true, force: true });
    await rm(serverRoot, { recursive: true, force: true });
  }
});
