import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopSessionStore } from "./session-store";

let directory = "";
let store: DesktopSessionStore | undefined;
afterEach(async () => {
  store?.close();
  store = undefined;
  if (directory) {
    await rm(directory, { recursive: true, force: true });
    directory = "";
  }
});
describe("desktop session timeline", () => {
  it("records session lifecycle and screenshot events in one ordered timeline", () => {
    directory = join(tmpdir(), `omi-session-${randomUUID()}`);
    const path = join(directory, "sessions.sqlite");
    store = new DesktopSessionStore(path);
    const session = store.start("Design review");
    expect(store.active()?.id).toBe(session.id);
    store.record({
      schemaVersion: "1.0",
      id: randomUUID(),
      sessionId: session.id,
      source: "screen",
      type: "screen.screenshot",
      occurredAt: new Date().toISOString(),
      sessionOffsetMs: 20,
      sequence: 1,
      payload: { localOnly: true },
    });
    store.stop();
    expect(store.active()).toBeUndefined();
    expect(store.timeline(session.id).map((event) => event.type)).toEqual([
      "session.started",
      "screen.screenshot",
      "session.stopped",
    ]);
  });
  it("marks an interrupted session on restart rather than leaving recording active", () => {
    directory = join(tmpdir(), `omi-session-${randomUUID()}`);
    const path = join(directory, "sessions.sqlite");
    store = new DesktopSessionStore(path);
    const session = store.start("Interrupted");
    store.close();
    store = undefined;
    store = new DesktopSessionStore(path);
    expect(store.active()).toBeUndefined();
    expect(store.timeline(session.id)).toHaveLength(1);
  });
});
