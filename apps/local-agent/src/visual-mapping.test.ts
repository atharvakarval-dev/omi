import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RepositoryEngine } from "@omi/repository-engine";
import {
  mapVisualTextToRepositories,
  resolveSnapshotFile,
} from "./visual-mapping";

let root = "";
afterEach(async () => {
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

describe("snapshot-backed file opening", () => {
  it("resolves indexed files inside their repository and rejects traversal", async () => {
    root = await mkdtemp(join(tmpdir(), "omi-visual-file-"));
    await mkdir(join(root, "src"));
    await writeFile(join(root, "package.json"), "{}\n");
    await writeFile(
      join(root, "src", "page.tsx"),
      "export function Page(){ return <main>Clients</main> }\n",
    );
    const engine = new RepositoryEngine({ databasePath: ":memory:" });
    try {
      const repository = await engine.registerRepository(root);
      const indexed = await engine.indexRepository(repository.repositoryId);
      const input = {
        repositoryId: repository.repositoryId,
        snapshotId: indexed.snapshotId,
        relativePath: "src/page.tsx",
      };
      const candidates = await mapVisualTextToRepositories(
        engine.getDatabase(),
        randomUUID(),
        "Clients",
      );
      expect(candidates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            repositoryId: repository.repositoryId,
            snapshotId: indexed.snapshotId,
            relativePath: "src/page.tsx",
            relationship: "inferred",
          }),
        ]),
      );

      expect(await resolveSnapshotFile(engine.getDatabase(), input)).toBe(
        join(root, "src", "page.tsx"),
      );
      await expect(
        resolveSnapshotFile(engine.getDatabase(), {
          ...input,
          relativePath: "../outside.tsx",
        }),
      ).rejects.toThrow(/invalid/);
      await expect(
        resolveSnapshotFile(engine.getDatabase(), {
          ...input,
          snapshotId: "a0a0a0a0-0000-4000-8000-000000000000",
        }),
      ).rejects.toThrow(/snapshot/);
    } finally {
      engine.close();
    }
  });
});
import { randomUUID } from "node:crypto";
