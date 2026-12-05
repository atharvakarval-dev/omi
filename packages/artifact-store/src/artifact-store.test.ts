import { mkdtemp, rm } from "node:fs/promises";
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
});
