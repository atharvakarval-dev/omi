import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResourceScheduler } from "@omi/model-runtime";
import {
  TranscriptRevisionSchema,
  TranscriptSegmentSchema,
  TranscriptionJobSchema,
  type TranscriptRevision,
  type TranscriptSegment,
  type TranscriptionJob,
} from "@omi/contracts";

export interface AudioChunkInput {
  readonly artifactId: string;
  readonly trackId: string;
  readonly source: "microphone" | "system_audio";
  readonly startOffsetMs: number;
  readonly endOffsetMs: number;
}
export interface TranscriptionRequest {
  readonly sessionId: string;
  readonly mode: "live" | "deferred" | "capture-only";
  readonly chunks: readonly AudioChunkInput[];
}
export interface TranscriptionProvider {
  readonly id: string;
  discover(): Promise<{ available: boolean; model?: string; detail: string }>;
  transcribe(
    path: string,
    signal: AbortSignal,
  ): Promise<
    readonly {
      startMs: number;
      endMs: number;
      text: string;
      language?: string;
    }[]
  >;
}

export class WhisperCppProvider implements TranscriptionProvider {
  readonly id = "whisper.cpp";
  constructor(
    private readonly binary = process.env.OMI_WHISPER_CPP_PATH,
    private readonly model = process.env.OMI_WHISPER_MODEL_PATH,
    private readonly threads = Math.max(
      1,
      Math.min(
        4,
        Number.parseInt(process.env.OMI_WHISPER_THREADS ?? "2", 10) || 2,
      ),
    ),
    private readonly timeoutMs = 10 * 60_000,
  ) {}
  async discover() {
    if (!this.binary || !this.model)
      return {
        available: false,
        detail:
          "Set OMI_WHISPER_CPP_PATH and OMI_WHISPER_MODEL_PATH to use a locally installed whisper.cpp runtime and model.",
      };
    try {
      const [binaryInfo, modelInfo] = await Promise.all([
        stat(this.binary),
        stat(this.model),
      ]);
      if (!binaryInfo.isFile() || !modelInfo.isFile())
        return {
          available: false,
          detail:
            "Configured whisper.cpp executable or model is not a regular file.",
        };
      return {
        available: true,
        model: this.model.split(/[\\/]/).pop(),
        detail: "Local CPU transcription runtime is configured.",
      };
    } catch {
      return {
        available: false,
        detail:
          "Configured whisper.cpp executable or model could not be found.",
      };
    }
  }
  async transcribe(path: string, signal: AbortSignal) {
    const ready = await this.discover();
    if (!ready.available) throw new Error(ready.detail);
    const outputBase = path + ".whisper";
    await new Promise<void>((resolvePromise, reject) => {
      const child = spawn(
        this.binary!,
        [
          "-m",
          this.model!,
          "-f",
          path,
          "-t",
          String(this.threads),
          "-ng",
          "-oj",
          "-of",
          outputBase,
        ],
        { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
      );
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (text) => {
        stderr = (stderr + text).slice(-4000);
      });
      const timer = setTimeout(() => child.kill(), this.timeoutMs);
      const abort = () => child.kill();
      signal.addEventListener("abort", abort, { once: true });
      child.once("error", reject);
      child.once("exit", (code) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (signal.aborted) reject(new Error("Transcription cancelled."));
        else if (code !== 0)
          reject(new Error(`whisper.cpp exited with code ${code}: ${stderr}`));
        else resolvePromise();
      });
    });
    const data = JSON.parse(await readFile(outputBase + ".json", "utf8")) as {
      transcription?: {
        offsets?: { from?: number; to?: number };
        text?: string;
      }[];
      result?: { language?: string };
    };
    return (data.transcription ?? [])
      .map((item) => ({
        startMs: parseWhisperTime(item.offsets?.from),
        endMs: parseWhisperTime(item.offsets?.to),
        text: (item.text ?? "").trim(),
        language: data.result?.language,
      }))
      .filter((item) => item.text);
  }
}
function parseWhisperTime(value: number | undefined): number {
  return Math.max(0, Math.round((value ?? 0) / 10));
}

type JobRow = {
  id: string;
  session_id: string;
  mode: string;
  status: string;
  artifact_ids: string;
  created_at: string;
  updated_at: string;
  error: string | null;
  progress: number;
};
type SegmentRow = {
  id: string;
  session_id: string;
  track_id: string;
  artifact_id: string;
  start_offset_ms: number;
  end_offset_ms: number;
  text: string;
  language: string | null;
  status: string;
  model: string;
};
type AudioSpan = {
  artifactId: string;
  batchStartMs: number;
  batchEndMs: number;
  sourceStartMs: number;
  sourceEndMs: number;
};

/** Durable local transcription queue sharing Omi's single inference scheduler. */
export class TranscriptionEngine {
  private readonly controllers = new Map<string, AbortController>();
  private readonly tasks = new Map<string, Promise<void>>();
  private readonly recoveryTimer: ReturnType<typeof setInterval>;
  private closing = false;
  constructor(
    private readonly db: DatabaseSync,
    private readonly scheduler: ResourceScheduler,
    private readonly provider: TranscriptionProvider,
    private readonly readArtifact: (artifactId: string) => Promise<Uint8Array>,
    private readonly options: {
      estimatedMemoryBytes?: number;
      timeoutMs?: number;
      beforeInference?: (signal: AbortSignal) => Promise<void>;
    } = {},
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS transcription_jobs(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,mode TEXT NOT NULL,status TEXT NOT NULL,artifact_ids TEXT NOT NULL,chunk_refs TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,error TEXT,progress REAL NOT NULL DEFAULT 0); CREATE INDEX IF NOT EXISTS transcription_jobs_status ON transcription_jobs(status,created_at); CREATE TABLE IF NOT EXISTS transcript_segments(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,track_id TEXT NOT NULL,artifact_id TEXT NOT NULL,start_offset_ms INTEGER NOT NULL,end_offset_ms INTEGER NOT NULL,text TEXT NOT NULL,language TEXT,status TEXT NOT NULL,model TEXT NOT NULL,UNIQUE(artifact_id,start_offset_ms,end_offset_ms,text)); CREATE TABLE IF NOT EXISTS transcript_revisions(id TEXT PRIMARY KEY,segment_id TEXT NOT NULL REFERENCES transcript_segments(id) ON DELETE CASCADE,text TEXT NOT NULL,revised_at TEXT NOT NULL);",
    );
    db.prepare(
      "UPDATE transcription_jobs SET status='queued',updated_at=? WHERE status='running'",
    ).run(new Date().toISOString());
    for (const row of db
      .prepare("SELECT id FROM transcription_jobs WHERE status='queued'")
      .all() as { id: string }[])
      setImmediate(() => this.start(row.id));
    this.recoveryTimer = setInterval(() => {
      for (const row of db
        .prepare("SELECT id FROM transcription_jobs WHERE status='deferred'")
        .all() as { id: string }[])
        this.retry(row.id);
    }, 10_000);
    this.recoveryTimer.unref?.();
  }
  async close() {
    this.closing = true;
    clearInterval(this.recoveryTimer);
    for (const [id, controller] of this.controllers) {
      controller.abort();
      this.scheduler.cancel(id);
    }
    this.db
      .prepare(
        "UPDATE transcription_jobs SET status='queued',updated_at=?,error=NULL WHERE status='running'",
      )
      .run(new Date().toISOString());
    await Promise.allSettled([...this.tasks.values()]);
  }
  async submit(request: TranscriptionRequest): Promise<TranscriptionJob> {
    if (
      request.chunks.length > 20_000 ||
      request.chunks.some(
        (c) =>
          c.endOffsetMs <= c.startOffsetMs ||
          !/^[0-9a-f-]{36}$/i.test(c.artifactId) ||
          !/^[0-9a-f-]{36}$/i.test(c.trackId),
      )
    )
      throw new Error("Invalid or excessive audio chunk references.");
    const id = randomUUID(),
      now = new Date().toISOString();
    const status = request.mode === "capture-only" ? "deferred" : "queued";
    this.db
      .prepare(
        "INSERT INTO transcription_jobs(id,session_id,mode,status,artifact_ids,chunk_refs,created_at,updated_at,progress) VALUES(?,?,?,?,?,?,?,?,0)",
      )
      .run(
        id,
        request.sessionId,
        request.mode,
        status,
        JSON.stringify(request.chunks.map((c) => c.artifactId)),
        JSON.stringify(request.chunks),
        now,
        now,
      );
    if (status === "queued") this.start(id);
    return this.get(id)!;
  }
  get(id: string): TranscriptionJob | undefined {
    const row = this.db
      .prepare("SELECT * FROM transcription_jobs WHERE id=?")
      .get(id) as JobRow | undefined;
    return row ? this.toJob(row) : undefined;
  }
  list(sessionId: string): readonly TranscriptionJob[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM transcription_jobs WHERE session_id=? ORDER BY created_at DESC",
        )
        .all(sessionId) as JobRow[]
    ).map((row) => this.toJob(row));
  }
  segments(sessionId: string): readonly TranscriptSegment[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM transcript_segments WHERE session_id=? ORDER BY start_offset_ms",
        )
        .all(sessionId) as SegmentRow[]
    ).map((row) => this.toSegment(row));
  }
  revise(segmentId: string, text: string): TranscriptRevision {
    const id = randomUUID(),
      revisedAt = new Date().toISOString();
    const row = this.db
      .prepare("SELECT id FROM transcript_segments WHERE id=?")
      .get(segmentId);
    if (!row || !text.trim() || text.length > 20_000)
      throw new Error("Transcript segment or revision text is invalid.");
    this.db
      .prepare(
        "INSERT INTO transcript_revisions(id,segment_id,text,revised_at) VALUES(?,?,?,?)",
      )
      .run(id, segmentId, text.trim(), revisedAt);
    return TranscriptRevisionSchema.parse({
      schemaVersion: "1.0",
      id,
      segmentId,
      text: text.trim(),
      revisedAt,
    });
  }
  revisions(segmentId: string): readonly TranscriptRevision[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM transcript_revisions WHERE segment_id=? ORDER BY revised_at",
        )
        .all(segmentId) as {
        id: string;
        segment_id: string;
        text: string;
        revised_at: string;
      }[]
    ).map((r) =>
      TranscriptRevisionSchema.parse({
        schemaVersion: "1.0",
        id: r.id,
        segmentId: r.segment_id,
        text: r.text,
        revisedAt: r.revised_at,
      }),
    );
  }
  allRevisions(sessionId: string): readonly TranscriptRevision[] {
    return (
      this.db
        .prepare(
          "SELECT r.* FROM transcript_revisions r JOIN transcript_segments s ON s.id=r.segment_id WHERE s.session_id=? ORDER BY r.revised_at",
        )
        .all(sessionId) as {
        id: string;
        segment_id: string;
        text: string;
        revised_at: string;
      }[]
    ).map((row) =>
      TranscriptRevisionSchema.parse({
        schemaVersion: "1.0",
        id: row.id,
        segmentId: row.segment_id,
        text: row.text,
        revisedAt: row.revised_at,
      }),
    );
  }
  deleteSession(sessionId: string): number {
    const rows = this.db
      .prepare(
        "SELECT id FROM transcription_jobs WHERE session_id=? AND status IN ('queued','running','deferred')",
      )
      .all(sessionId) as { id: string }[];
    for (const row of rows) this.cancel(row.id);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const jobs = Number(
        this.db
          .prepare("DELETE FROM transcription_jobs WHERE session_id=?")
          .run(sessionId).changes,
      );
      this.db
        .prepare("DELETE FROM transcript_segments WHERE session_id=?")
        .run(sessionId);
      this.db.exec("COMMIT");
      return jobs;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  cancel(id: string): boolean {
    const row = this.get(id);
    if (!row || !["queued", "running", "deferred"].includes(row.status))
      return false;
    this.controllers.get(id)?.abort();
    this.scheduler.cancel(id);
    this.update(id, "cancelled");
    return true;
  }
  retry(id: string): boolean {
    const row = this.get(id);
    if (!row || !["deferred", "failed"].includes(row.status)) return false;
    this.update(id, "queued", undefined, 0);
    this.start(id);
    return true;
  }
  async health() {
    return {
      schemaVersion: "1.0",
      provider: this.provider.id,
      ...(await this.provider.discover()),
    };
  }
  private start(id: string): void {
    if (this.closing || this.tasks.has(id)) return;
    const task = this.run(id);
    this.tasks.set(id, task);
    void task.then(
      () => this.tasks.delete(id),
      () => this.tasks.delete(id),
    );
  }
  private async run(id: string): Promise<void> {
    if (this.closing) return;
    const row = this.db
      .prepare("SELECT * FROM transcription_jobs WHERE id=?")
      .get(id) as (JobRow & { chunk_refs: string }) | undefined;
    if (!row) return;
    const controller = new AbortController();
    this.controllers.set(id, controller);
    this.update(id, "running");
    const refs = JSON.parse(row.chunk_refs) as AudioChunkInput[];
    try {
      const result = await this.scheduler.schedule(
        id,
        {
          priority: "background",
          estimatedMemoryBytes:
            this.options.estimatedMemoryBytes ?? 1024 * 1024 * 1024,
          signal: controller.signal,
          prepare: this.options.beforeInference,
        },
        async (signal) => {
          const temp = await mkdtemp(join(tmpdir(), "omi-transcription-"));
          try {
            const byTrack = new Map<string, AudioChunkInput[]>();
            for (const ref of refs) {
              const group = byTrack.get(ref.trackId) ?? [];
              group.push(ref);
              byTrack.set(ref.trackId, group);
            }
            const batches = [...byTrack.values()].flatMap((group) => {
              group.sort((a, b) => a.startOffsetMs - b.startOffsetMs);
              const values: AudioChunkInput[][] = [];
              for (let i = 0; i < group.length; i += 24)
                values.push(group.slice(i, i + 24));
              return values;
            });
            let completedChunks = 0;
            for (
              let batchIndex = 0;
              batchIndex < batches.length;
              batchIndex++
            ) {
              if (signal.aborted) throw new Error("Transcription cancelled.");
              const batch = batches[batchIndex]!,
                pcmParts: Uint8Array[] = [],
                spans: AudioSpan[] = [];
              let batchSamples = 0;
              let previousEnd = 0;
              for (const ref of batch) {
                const pcm = extractPcm(await this.readArtifact(ref.artifactId));
                const sampleCount = Math.floor(pcm.byteLength / 2);
                let trimSamples = 0;
                if (previousEnd > ref.startOffsetMs)
                  trimSamples = Math.min(
                    sampleCount,
                    Math.round((previousEnd - ref.startOffsetMs) * 16),
                  );
                const kept = pcm.subarray(trimSamples * 2);
                if (!kept.length) continue;
                const durationMs = kept.byteLength / 32;
                const span: AudioSpan = {
                  artifactId: ref.artifactId,
                  batchStartMs: batchSamples / 16,
                  batchEndMs: batchSamples / 16 + durationMs,
                  sourceStartMs: ref.startOffsetMs + trimSamples / 16,
                  sourceEndMs:
                    ref.startOffsetMs + trimSamples / 16 + durationMs,
                };
                spans.push(span);
                pcmParts.push(kept);
                batchSamples += kept.byteLength / 2;
                previousEnd = ref.endOffsetMs;
              }
              if (spans.length) {
                const path = join(temp, `batch-${batchIndex}.wav`);
                await writeFile(path, makePcmWav(pcmParts), { mode: 0o600 });
                const parts = await this.provider.transcribe(path, signal);
                if (signal.aborted) throw new Error("Transcription cancelled.");
                for (const part of parts) {
                  const startSpan =
                    spans.find(
                      (span) =>
                        part.startMs >= span.batchStartMs &&
                        part.startMs < span.batchEndMs,
                    ) ?? spans[0]!;
                  const endSpan =
                    spans.find(
                      (span) =>
                        part.endMs > span.batchStartMs &&
                        part.endMs <= span.batchEndMs,
                    ) ?? startSpan;
                  const startOffsetMs = Math.round(
                    startSpan.sourceStartMs +
                      Math.max(0, part.startMs - startSpan.batchStartMs),
                  );
                  const endOffsetMs = Math.max(
                    startOffsetMs,
                    Math.round(
                      endSpan.sourceStartMs +
                        Math.min(
                          endSpan.batchEndMs - endSpan.batchStartMs,
                          part.endMs - endSpan.batchStartMs,
                        ),
                    ),
                  );
                  const item = TranscriptSegmentSchema.parse({
                    schemaVersion: "1.0",
                    id: randomUUID(),
                    sessionId: row.session_id,
                    trackId: batch[0]!.trackId,
                    artifactId: startSpan.artifactId,
                    startOffsetMs,
                    endOffsetMs,
                    text: part.text,
                    language: part.language,
                    status: "final",
                    model: {
                      provider: this.provider.id,
                      name: "local-whisper",
                      version: "configured",
                    },
                  });
                  this.db
                    .prepare(
                      "INSERT OR IGNORE INTO transcript_segments(id,session_id,track_id,artifact_id,start_offset_ms,end_offset_ms,text,language,status,model) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    )
                    .run(
                      item.id,
                      item.sessionId,
                      item.trackId,
                      item.artifactId,
                      item.startOffsetMs,
                      item.endOffsetMs,
                      item.text,
                      item.language ?? null,
                      item.status,
                      JSON.stringify(item.model),
                    );
                }
              }
              completedChunks += batch.length;
              this.update(
                id,
                "running",
                undefined,
                completedChunks / Math.max(1, refs.length),
              );
            }
            return true;
          } finally {
            await rm(temp, { recursive: true, force: true });
          }
        },
      );
      if (this.closing) this.update(id, "queued", undefined, 0);
      else if (result.state === "deferred")
        this.update(id, "deferred", "Waiting for available memory.");
      else this.update(id, "completed", undefined, 1);
    } catch (error) {
      this.update(
        id,
        this.closing
          ? "queued"
          : controller.signal.aborted
            ? "cancelled"
            : "failed",
        this.closing
          ? undefined
          : error instanceof Error
            ? error.message
            : "Transcription failed.",
      );
    } finally {
      this.controllers.delete(id);
    }
  }
  private update(
    id: string,
    status: string,
    error?: string,
    progress?: number,
  ) {
    this.db
      .prepare(
        "UPDATE transcription_jobs SET status=?,updated_at=?,error=?,progress=COALESCE(?,progress) WHERE id=?",
      )
      .run(
        status,
        new Date().toISOString(),
        error ?? null,
        progress ?? null,
        id,
      );
  }
  private toJob(row: JobRow): TranscriptionJob {
    return TranscriptionJobSchema.parse({
      schemaVersion: "1.0",
      id: row.id,
      sessionId: row.session_id,
      mode: row.mode,
      status: row.status,
      artifactIds: JSON.parse(row.artifact_ids),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.error ? { error: row.error } : {}),
      progress: row.progress,
    });
  }
  private toSegment(row: SegmentRow): TranscriptSegment {
    return TranscriptSegmentSchema.parse({
      schemaVersion: "1.0",
      id: row.id,
      sessionId: row.session_id,
      trackId: row.track_id,
      artifactId: row.artifact_id,
      startOffsetMs: row.start_offset_ms,
      endOffsetMs: row.end_offset_ms,
      text: row.text,
      ...(row.language ? { language: row.language } : {}),
      status: row.status,
      model: JSON.parse(row.model),
    });
  }
}

function extractPcm(wav: Uint8Array): Uint8Array {
  if (
    wav.length < 44 ||
    String.fromCharCode(...wav.subarray(0, 4)) !== "RIFF" ||
    String.fromCharCode(...wav.subarray(8, 12)) !== "WAVE"
  )
    throw new Error("Audio artifact is not a WAV file.");
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let offset = 12;
  let validFormat = false;
  while (offset + 8 <= wav.length) {
    const id = String.fromCharCode(...wav.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + size;
    if (end > wav.length) throw new Error("Audio WAV chunk is truncated.");
    if (id === "fmt ") {
      validFormat =
        view.getUint16(start, true) === 1 &&
        view.getUint16(start + 2, true) === 1 &&
        view.getUint32(start + 4, true) === 16_000 &&
        view.getUint16(start + 14, true) === 16;
    }
    if (id === "data") {
      if (!validFormat)
        throw new Error("Audio WAV format is not 16 kHz mono PCM.");
      return wav.slice(start, end);
    }
    offset = end + (size % 2);
  }
  throw new Error("Audio WAV data chunk is missing.");
}
function makePcmWav(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.byteLength, 0);
  const wav = new Uint8Array(44 + length);
  const view = new DataView(wav.buffer);
  const put = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++)
      wav[offset + i] = value.charCodeAt(i);
  };
  put(0, "RIFF");
  view.setUint32(4, wav.length - 8, true);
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
  view.setUint32(40, length, true);
  let offset = 44;
  for (const part of parts) {
    wav.set(part, offset);
    offset += part.byteLength;
  }
  return wav;
}
