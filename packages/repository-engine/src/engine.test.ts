import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RepositoryEngine } from "./engine";
import { resolve } from "node:path";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "omi-engine-"));
  roots.push(root);
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ dependencies: { react: "*", express: "*" } }),
  );
  await writeFile(
    join(root, "src", "client.tsx"),
    `import React from "react";\nexport function Client(){ return <button/> }\nfetch("/v1/users")`,
  );
  await writeFile(
    join(root, "src", "api.ts"),
    `import express from "express"; const app=express(); app.get("/v1/users", (req,res)=>res.send([]));`,
  );
  return root;
}

describe("RepositoryEngine", () => {
  it("indexes the React and NestJS fixture repositories with route and DI evidence", async () => {
    const engine = new RepositoryEngine({ databasePath: ":memory:" });
    const reactRoot = resolve(__dirname, "../test/fixtures/react-app");
    const nestRoot = resolve(__dirname, "../test/fixtures/nestjs-app");
    const mongooseRoot = resolve(__dirname, "../test/fixtures/mongoose-app");
    try {
      const react = await engine.registerRepository(reactRoot);
      const nest = await engine.registerRepository(nestRoot);
      const mongoose = await engine.registerRepository(mongooseRoot);
      const reactIndex = await engine.indexRepository(react.repositoryId);
      const nestIndex = await engine.indexRepository(nest.repositoryId);
      const mongooseIndex = await engine.indexRepository(mongoose.repositoryId);
      expect(reactIndex.frameworks).toContain("react");
      expect(nestIndex.frameworks).toContain("nestjs");
      expect(mongooseIndex.frameworks).toContain("mongoose");
      expect(nestIndex.stats.endpointCount).toBe(1);
      const db = engine.getDatabase().getDb();
      expect(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM dependencies WHERE specifier='./users.service' AND confidence='verified'",
            )
            .get() as { n: number }
        ).n,
      ).toBe(1);
      expect(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM relationships WHERE relation='injects' AND target_name='UsersService'",
            )
            .get() as { n: number }
        ).n,
      ).toBe(1);
    } finally {
      engine.close();
    }
  });
  it("extracts symbols, routes and verified local imports while excluding secrets", async () => {
    const root = await fixture();
    await writeFile(join(root, ".env"), "TOKEN=not-indexed");
    const engine = new RepositoryEngine({ databasePath: ":memory:" });
    try {
      const registered = await engine.registerRepository(root);
      const result = await engine.indexRepository(registered.repositoryId);
      expect(result.frameworks).toContain("react");
      expect(result.frameworks).toContain("express");
      expect(result.stats.symbolCount).toBeGreaterThan(0);
      expect(result.stats.endpointCount).toBe(1);
      const db = engine.getDatabase().getDb();
      expect(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM files WHERE current_path='.env'",
            )
            .get() as { n: number }
        ).n,
      ).toBe(0);
      expect(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM api_calls WHERE path='/v1/users'",
            )
            .get() as { n: number }
        ).n,
      ).toBe(1);
    } finally {
      engine.close();
    }
  });

  it("updates incrementally and records deletion and rename in snapshot views", async () => {
    const root = await fixture();
    const dbPath = join(root, "..", "omi-test.sqlite");
    const engine = new RepositoryEngine({ databasePath: dbPath });
    try {
      const registered = await engine.registerRepository(root);
      const first = await engine.indexRepository(registered.repositoryId);
      await rm(join(root, "src", "api.ts"));
      await writeFile(
        join(root, "src", "renamed.ts"),
        `export function renamed(){ return 2 }`,
      );
      const second = await engine.indexRepository(registered.repositoryId);
      expect(second.snapshotId).not.toBe(first.snapshotId);
      expect(second.stats.reusedFileVersionCount).toBeGreaterThan(0);
      const db = engine.getDatabase().getDb();
      expect(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM snapshot_files WHERE snapshot_id=? AND relative_path='src/api.ts'",
            )
            .get(second.snapshotId) as { n: number }
        ).n,
      ).toBe(0);
      expect(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM files WHERE current_path='src/renamed.ts' AND deleted_at IS NULL",
            )
            .get() as { n: number }
        ).n,
      ).toBe(1);
    } finally {
      engine.close();
      await rm(dbPath, { force: true });
      await rm(dbPath + "-wal", { force: true });
      await rm(dbPath + "-shm", { force: true });
    }
  });

  it("rejects paths outside the explicitly configured repository root", async () => {
    const root = await fixture();
    const other = await mkdtemp(join(tmpdir(), "omi-outside-"));
    roots.push(other);
    const engine = new RepositoryEngine({
      databasePath: ":memory:",
      allowedRoots: [root],
    });
    try {
      await expect(engine.registerRepository(other)).rejects.toThrow(
        /allowlist/,
      );
    } finally {
      engine.close();
    }
  });
});
