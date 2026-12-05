import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalArtifactStore } from "./index";

let directory = "";
let store: LocalArtifactStore | undefined;
afterEach(async () => {
  store?.close();
  store = undefined;
  if (directory) {
    await rm(directory, { recursive: true, force: true });
    directory = "";
  }
});

describe("local artifact store", () => {
  it("writes content-addressed artifacts atomically and verifies reads", async () => {
    directory = await mkdtemp(join(tmpdir(), "omi-artifact-"));
    store = new LocalArtifactStore(directory);
    const image = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(image);
    image.write("IHDR", 12, "ascii");
    image.writeUInt32BE(1, 16);
    image.writeUInt32BE(1, 20);
    const artifact = await store.store(image, {
      sessionId: "session-1",
      capturedAt: new Date().toISOString(),
      mimeType: "image/png",
      source: "screen",
    });
    expect(artifact.localPath).toContain(artifact.sha256);
    expect(Buffer.from(await store.read(artifact.id))).toEqual(image);
    expect(await store.diskUsageBytes()).toBe(image.byteLength);
  });

  it("keeps deduplicated image references scoped to each session", async () => {
    directory = await mkdtemp(join(tmpdir(), "omi-artifact-sessions-"));
    store = new LocalArtifactStore(directory);
    const image = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(image);
    image.write("IHDR", 12, "ascii");
    image.writeUInt32BE(1, 16);
    image.writeUInt32BE(1, 20);
    const capturedAt = new Date().toISOString();
    const first = await store.store(image, {
      sessionId: "session-first",
      capturedAt,
      mimeType: "image/png",
      source: "screen",
    });
    const second = await store.store(image, {
      sessionId: "session-second",
      capturedAt,
      mimeType: "image/png",
      source: "screen",
    });

    expect(first.id).not.toBe(second.id);
    expect(first.sessionId).toBe("session-first");
    expect(second.sessionId).toBe("session-second");
    expect(first.localPath).toBe(second.localPath);
    expect(await store.diskUsageBytes()).toBe(image.byteLength);
    await store.delete(first.id);
    expect(store.get(second.id)?.sessionId).toBe("session-second");
    expect(Buffer.from(await store.read(second.id))).toEqual(image);
  });

  it("migrates the previous global-deduplication artifact schema", async () => {
    directory = await mkdtemp(join(tmpdir(), "omi-artifact-migration-"));
    const databasePath = join(directory, "artifacts.sqlite");
    const image = Buffer.from([255, 216, 255, 9]);
    const sha256 = createHash("sha256").update(image).digest("hex");
    const relativePath = `${sha256.slice(0, 2)}\\${sha256}.jpg`;
    const legacyDb = new DatabaseSync(databasePath);
    legacyDb.exec(
      "CREATE TABLE artifacts(id TEXT PRIMARY KEY,sha256 TEXT NOT NULL UNIQUE,byte_length INTEGER NOT NULL,mime_type TEXT NOT NULL,session_id TEXT NOT NULL,captured_at TEXT NOT NULL,source TEXT NOT NULL,retention_until TEXT,relative_path TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL)",
    );
    legacyDb
      .prepare("INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(
        "ae94f9f8-7975-4f27-8e28-07d66f39e7ad",
        sha256,
        image.byteLength,
        "image/jpeg",
        "session-old",
        new Date().toISOString(),
        "screen",
        null,
        relativePath,
        new Date().toISOString(),
      );
    legacyDb.close();
    const fullPath = join(directory, "objects", relativePath);
    await mkdir(join(fullPath, ".."), { recursive: true });
    await writeFile(fullPath, image);
    store = new LocalArtifactStore(directory, databasePath);

    const migrated = store.get("ae94f9f8-7975-4f27-8e28-07d66f39e7ad");
    expect(migrated?.sessionId).toBe("session-old");
    const secondSession = await store.store(image, {
      sessionId: "session-new",
      capturedAt: new Date().toISOString(),
      mimeType: "image/jpeg",
      source: "screen",
    });
    expect(secondSession.sessionId).toBe("session-new");
    expect(await store.diskUsageBytes()).toBe(image.byteLength);
  });

  it("rejects MIME spoofing and safely deletes expired content", async () => {
    directory = await mkdtemp(join(tmpdir(), "omi-artifact-"));
    store = new LocalArtifactStore(directory);
    await expect(
      store.store(Buffer.from("not png"), {
        sessionId: "session-2",
        capturedAt: new Date().toISOString(),
        mimeType: "image/png",
        source: "screen",
      }),
    ).rejects.toThrow(/does not match/);
    const jpeg = Buffer.from([255, 216, 255, 0]);
    const artifact = await store.store(jpeg, {
      sessionId: "session-2",
      capturedAt: new Date().toISOString(),
      mimeType: "image/jpeg",
      source: "screen",
      retentionUntil: new Date(Date.now() - 1000).toISOString(),
    });
    await expect(store.pruneExpired()).resolves.toBe(1);
    expect(store.get(artifact.id)).toBeUndefined();
  });

  it("enforces the configured total artifact quota", async () => {
    directory = await mkdtemp(join(tmpdir(), "omi-artifact-"));
    store = new LocalArtifactStore(
      directory,
      join(directory, "artifacts.sqlite"),
      7,
    );
    await store.store(Buffer.from([255, 216, 255, 0]), {
      sessionId: "session-3",
      capturedAt: new Date().toISOString(),
      mimeType: "image/jpeg",
      source: "screen",
    });
    await expect(
      store.store(Buffer.from([255, 216, 255, 1]), {
        sessionId: "session-3",
        capturedAt: new Date().toISOString(),
        mimeType: "image/jpeg",
        source: "screen",
      }),
    ).rejects.toThrow(/storage limit reached/);
  });

  it("applies and persists per-session retention rules", async () => {
    directory = await mkdtemp(join(tmpdir(), "omi-artifact-retention-"));
    store = new LocalArtifactStore(directory);
    const sessionId = "d4e1d0a2-479f-4d08-967e-687f166c3638";
    store.setSessionRetention(
      sessionId,
      7,
      new Date("2026-01-01T00:00:00.000Z"),
    );
    const artifact = await store.store(Buffer.from([255, 216, 255, 1]), {
      sessionId,
      capturedAt: "2026-01-02T00:00:00.000Z",
      mimeType: "image/jpeg",
      source: "manual",
    });
    expect(artifact.retentionUntil).toBe("2026-01-09T00:00:00.000Z");
    store.setSessionRetention(sessionId, 0);
    const retained = await store.store(Buffer.from([255, 216, 255, 2]), {
      sessionId,
      capturedAt: new Date().toISOString(),
      mimeType: "image/jpeg",
      source: "manual",
      retentionUntil: new Date(Date.now() + 1000).toISOString(),
    });
    expect(retained.retentionUntil).toBeUndefined();
  });
});
