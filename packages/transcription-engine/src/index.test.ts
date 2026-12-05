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
  await engine?.close();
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
function pcmWav() {
  const bytes = new Uint8Array(44 + 96_000);
  const view = new DataView(bytes.buffer);
  const put = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++)
      bytes[offset + i] = value.charCodeAt(i);
  };
  put(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  put(8, "WAVE");
  put(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, "data");
  view.setUint32(40, 96_000, true);
  return bytes;
}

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
      async () => pcmWav(),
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
  it("batches bounded chunks per track and maps timestamps back to their artifact", async () => {
    directory = await mkdtemp(join(tmpdir(), "omi-transcription-batch-"));
    db = new DatabaseSync(join(directory, "local.sqlite"));
    scheduler = new ResourceScheduler({
      availableMemory: () => 8 * 1024 ** 3,
      reservedMemoryBytes: 0,
    });
    let calls = 0;
    const provider: TranscriptionProvider = {
      id: "mock",
      async discover() {
        return { available: true, detail: "ready" };
      },
      async transcribe() {
        calls++;
        return [{ startMs: 3500, endMs: 4200, text: "second audio chunk" }];
      },
    };
    engine = new TranscriptionEngine(
      db,
      scheduler,
      provider,
      async () => pcmWav(),
      { estimatedMemoryBytes: 1 },
    );
    const sessionId = "c4a46d55-7d6b-4aef-ab48-da7e0d495bdd",
      trackId = "cb645f01-0673-47ef-9ae8-c2134948d66a",
      first = "cb5f9215-5b7e-4a04-8931-2b7f4fa5c73f",
      second = "6716acac-1dae-4351-99dc-f764166919f4";
    const job = await engine.submit({
      sessionId,
      mode: "deferred",
      chunks: [
        {
          artifactId: first,
          trackId,
          source: "microphone",
          startOffsetMs: 4000,
          endOffsetMs: 7000,
        },
        {
          artifactId: second,
          trackId,
          source: "microphone",
          startOffsetMs: 7000,
          endOffsetMs: 10000,
        },
      ],
    });
    await waitFor(() => engine!.get(job.id)?.status === "completed");
    const result = engine.segments(sessionId)[0]!;
    expect(calls).toBe(1);
    expect(result.artifactId).toBe(second);
    expect(result.startOffsetMs).toBe(7500);
    expect(result.endOffsetMs).toBe(8200);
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
