import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ResourceScheduler } from "@omi/model-runtime";
import {
  TranscriptionEngine,
  WhisperCppProvider,
  type TranscriptionProvider,
} from "./index";

let directory = "";
let db: DatabaseSync | undefined;
let engine: TranscriptionEngine | undefined;
let scheduler: ResourceScheduler | undefined;
afterEach(async () => {
  engine?.close();
  await scheduler?.dispose();
  db?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
  engine = undefined;
  scheduler = undefined;
  db = undefined;
  directory = "";
});
const waitFor = async (predicate: () => boolean) => {
  for (let n = 0; n < 100; n++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for transcription job.");
};

describe("local transcription engine", () => {
  it("persists mock timestamped segments and immutable corrections", async () => {
    directory = await mkdtemp(join(tmpdir(), "omi-transcription-"));
    db = new DatabaseSync(join(directory, "local.sqlite"));
    scheduler = new ResourceScheduler({
      availableMemory: () => 8 * 1024 ** 3,
      reservedMemoryBytes: 0,
    });
    const provider: TranscriptionProvider = {
      id: "mock",
      async discover() {
        return { available: true, model: "mock", detail: "Mock provider" };
      },
      async transcribe() {
        return [
          { startMs: 300, endMs: 1200, text: "Connect the UI to the API" },
        ];
      },
    };
    engine = new TranscriptionEngine(
      db,
      scheduler,
      provider,
      async () => new Uint8Array([1, 2, 3]),
      { estimatedMemoryBytes: 1 },
    );
    const sessionId = "9f9e0ad5-4f54-4fdd-a5bf-2e11e0528926",
      trackId = "5255dc7a-e735-4c1d-a4da-52fcb558ddc1",
      artifactId = "016db3c1-6eb6-42bc-b244-809ac92d1bd9";
    const job = await engine.submit({
      sessionId,
      mode: "deferred",
      chunks: [
        {
          artifactId,
          trackId,
          source: "microphone",
          startOffsetMs: 4000,
          endOffsetMs: 7000,
        },
      ],
    });
    await waitFor(() => engine!.get(job.id)?.status === "completed");
    const segment = engine.segments(sessionId)[0]!;
    expect(segment.startOffsetMs).toBe(4300);
    expect(segment.endOffsetMs).toBe(5200);
    expect(segment.text).toMatch(/Connect/);
    engine.revise(segment.id, "Connect the interface to the API");
    expect(engine.segments(sessionId)[0]?.text).toBe(
      "Connect the UI to the API",
    );
    expect(engine.revisions(segment.id)).toHaveLength(1);
  });
  it("recovers interrupted running jobs and reports an unconfigured runtime", async () => {
    directory = await mkdtemp(join(tmpdir(), "omi-transcription-recovery-"));
    db = new DatabaseSync(join(directory, "local.sqlite"));
    scheduler = new ResourceScheduler({
      availableMemory: () => 0,
      reservedMemoryBytes: 0,
    });
    const now = new Date().toISOString();
    db.prepare(
      "CREATE TABLE transcription_jobs(id TEXT PRIMARY KEY,session_id TEXT,mode TEXT,status TEXT,artifact_ids TEXT,chunk_refs TEXT,created_at TEXT,updated_at TEXT,error TEXT,progress REAL)",
    ).run();
    const id = "b8f40dc2-b7a1-4c6e-b45f-d2be6094fc20";
    db.prepare(
      "INSERT INTO transcription_jobs VALUES(?,?,?,?,?,?,?,?,?,?)",
    ).run(
      id,
      "c89158c2-7968-4bc5-9744-fb09b931ba5e",
      "deferred",
      "running",
      "[]",
      "[]",
      now,
      now,
      null,
      0,
    );
    const provider: TranscriptionProvider = {
      id: "mock",
      async discover() {
        return { available: false, detail: "Not configured" };
      },
      async transcribe() {
        return [];
      },
    };
    engine = new TranscriptionEngine(
      db,
      scheduler,
      provider,
      async () => new Uint8Array(),
      { estimatedMemoryBytes: 999 },
    );
    await waitFor(() => engine!.get(id)?.status === "deferred");
    expect(
      (await new WhisperCppProvider(undefined, undefined).discover()).available,
    ).toBe(false);
  });
});
