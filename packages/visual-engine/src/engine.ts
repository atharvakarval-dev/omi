import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  OCRJobSchema,
  VisualEvidenceSchema,
  type OCRJob,
  type OCRResult,
  type VisualEvidence,
  type VisualRepositoryMatch,
} from "@omi/contracts";
import type { ResourceScheduler } from "@omi/model-runtime";
import {
  extractVisualEntities,
  scoreScreenshot,
  textDifferencePercent,
} from "./significance";
import type { OCRProvider } from "./tesseract-cli";

export interface VisualEngineOptions {
  readonly estimatedMemoryBytes?: number;
  readonly maxPendingPerSession?: number;
  readonly onSignificant?: (evidence: VisualEvidence) => Promise<void> | void;
  readonly mapRepositoryText?: (
    evidenceId: string,
    text: string,
  ) => Promise<readonly VisualRepositoryMatch[]>;
  readonly deleteCandidateArtifact?: (artifactId: string) => Promise<void>;
}
interface OCRRow {
  id: string;
  evidence_id: string;
  session_id: string;
  artifact_id: string;
  status: OCRJob["status"];
  created_at: string;
  updated_at: string;
  error: string | null;
}
interface EvidenceRow {
  id: string;
  session_id: string;
  evidence_json: string;
}

/** Local durable OCR queue coordinated through Omi's shared resource scheduler. */
export class VisualEngine {
  private readonly controllers = new Map<string, AbortController>();
  private readonly tasks = new Map<string, Promise<void>>();
  private readonly recoveryTimer: ReturnType<typeof setInterval>;
  private closing = false;

  constructor(
    private readonly db: DatabaseSync,
    private readonly scheduler: ResourceScheduler,
    private readonly provider: OCRProvider,
    private readonly artifactPath: (artifactId: string) => string | undefined,
    private readonly options: VisualEngineOptions = {},
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS visual_evidence(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,artifact_id TEXT NOT NULL,evidence_json TEXT NOT NULL,created_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS visual_evidence_session ON visual_evidence(session_id,created_at); CREATE TABLE IF NOT EXISTS ocr_jobs(id TEXT PRIMARY KEY,evidence_id TEXT NOT NULL,session_id TEXT NOT NULL,artifact_id TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,error TEXT,UNIQUE(evidence_id)); CREATE INDEX IF NOT EXISTS ocr_jobs_status ON ocr_jobs(status,created_at); CREATE TABLE IF NOT EXISTS ocr_results(id TEXT PRIMARY KEY,evidence_id TEXT NOT NULL UNIQUE,session_id TEXT NOT NULL,artifact_id TEXT NOT NULL,result_json TEXT NOT NULL,completed_at TEXT NOT NULL);",
    );
    db.prepare(
      "UPDATE ocr_jobs SET status='queued',updated_at=?,error=NULL WHERE status='running'",
    ).run(new Date().toISOString());
    for (const row of db
      .prepare("SELECT id FROM ocr_jobs WHERE status='queued'")
      .all() as { id: string }[])
      setImmediate(() => this.start(row.id));
    this.recoveryTimer = setInterval(() => {
      for (const row of db
        .prepare("SELECT id FROM ocr_jobs WHERE status='deferred'")
        .all() as { id: string }[])
        this.retry(row.id);
    }, 15_000);
    this.recoveryTimer.unref?.();
  }

  async health(signal?: AbortSignal) {
    return this.provider.health(signal);
  }

  async submit(input: VisualEvidence): Promise<OCRJob> {
    if (this.closing) throw new Error("Visual processing is shutting down.");
    const evidence = VisualEvidenceSchema.parse(input);
    const existing = this.getJobForEvidence(evidence.id);
    if (existing) return existing;
    const activeCount = Number(
      (
        this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM ocr_jobs WHERE session_id=? AND status IN ('queued','running','deferred')",
          )
          .get(evidence.sessionId) as { count: number }
      ).count,
    );
    const maxPending = this.options.maxPendingPerSession ?? 40;
    if (activeCount >= maxPending)
      throw new Error(
        "The session OCR queue is full. Pause capture and retry later.",
      );
    const now = new Date().toISOString();
    const job: OCRJob = {
      schemaVersion: "1.0",
      id: randomUUID(),
      evidenceId: evidence.id,
      sessionId: evidence.sessionId,
      artifactId: evidence.artifactId,
      status: "queued",
      createdAt: now,
      updatedAt: now,
    };
    const initial = {
      ...evidence,
      processingStatus: "processing" as const,
    };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "INSERT INTO visual_evidence(id,session_id,artifact_id,evidence_json,created_at) VALUES(?,?,?,?,?)",
        )
        .run(
          evidence.id,
          evidence.sessionId,
          evidence.artifactId,
          JSON.stringify(initial),
          now,
        );
      this.db
        .prepare(
          "INSERT INTO ocr_jobs(id,evidence_id,session_id,artifact_id,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          job.id,
          job.evidenceId,
          job.sessionId,
          job.artifactId,
          job.status,
          now,
          now,
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    setImmediate(() => this.start(job.id));
    return job;
  }

  getJob(id: string): OCRJob | undefined {
    const row = this.db.prepare("SELECT * FROM ocr_jobs WHERE id=?").get(id) as
      OCRRow | undefined;
    return row ? toJob(row) : undefined;
  }
  getJobForEvidence(evidenceId: string): OCRJob | undefined {
    const row = this.db
      .prepare("SELECT * FROM ocr_jobs WHERE evidence_id=?")
      .get(evidenceId) as OCRRow | undefined;
    return row ? toJob(row) : undefined;
  }
  listJobs(sessionId: string): readonly OCRJob[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM ocr_jobs WHERE session_id=? ORDER BY created_at",
        )
        .all(sessionId) as unknown as OCRRow[]
    ).map(toJob);
  }
  listEvidence(sessionId: string): readonly VisualEvidence[] {
    return (
      this.db
        .prepare(
          "SELECT evidence_json FROM visual_evidence WHERE session_id=? ORDER BY created_at",
        )
        .all(sessionId) as { evidence_json: string }[]
    ).map((row) => VisualEvidenceSchema.parse(JSON.parse(row.evidence_json)));
  }
  result(evidenceId: string): OCRResult | undefined {
    const row = this.db
      .prepare("SELECT result_json FROM ocr_results WHERE evidence_id=?")
      .get(evidenceId) as { result_json: string } | undefined;
    return row ? (JSON.parse(row.result_json) as OCRResult) : undefined;
  }
  retry(id: string): boolean {
    if (this.closing || this.controllers.has(id)) return false;
    const row = this.getJob(id);
    if (!row || (row.status !== "failed" && row.status !== "deferred"))
      return false;
    this.db
      .prepare(
        "UPDATE ocr_jobs SET status='queued',updated_at=?,error=NULL WHERE id=?",
      )
      .run(new Date().toISOString(), id);
    setImmediate(() => this.start(id));
    return true;
  }
  cancel(id: string): boolean {
    const controller = this.controllers.get(id);
    if (controller) {
      controller.abort();
      this.scheduler.cancel(`visual:${id}`);
    }
    const changed = this.db
      .prepare(
        "UPDATE ocr_jobs SET status='cancelled',updated_at=?,error='Cancelled by the user.' WHERE id=? AND status IN ('queued','running','deferred')",
      )
      .run(new Date().toISOString(), id).changes;
    return changed > 0;
  }
  deleteSession(sessionId: string): void {
    for (const row of this.db
      .prepare("SELECT id FROM ocr_jobs WHERE session_id=?")
      .all(sessionId) as { id: string }[])
      this.cancel(row.id);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare("DELETE FROM ocr_results WHERE session_id=?")
        .run(sessionId);
      this.db.prepare("DELETE FROM ocr_jobs WHERE session_id=?").run(sessionId);
      this.db
        .prepare("DELETE FROM visual_evidence WHERE session_id=?")
        .run(sessionId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  async close(): Promise<void> {
    this.closing = true;
    clearInterval(this.recoveryTimer);
    for (const [id, controller] of this.controllers) {
      controller.abort();
      this.scheduler.cancel(`visual:${id}`);
    }
    await Promise.allSettled(this.tasks.values());
  }

  private start(id: string): void {
    if (this.closing || this.tasks.has(id)) return;
    const job = this.getJob(id);
    if (!job || job.status !== "queued") return;
    const evidence = this.getEvidence(job.evidenceId);
    if (!evidence) {
      this.setJob(id, "failed", "Visual evidence record was not found.");
      return;
    }
    const imagePath = this.artifactPath(job.artifactId);
    if (!imagePath) {
      this.setJob(
        id,
        "failed",
        "The local screenshot artifact is unavailable.",
      );
      void this.finalizeWithoutOCR(
        evidence,
        "The local screenshot artifact is unavailable.",
      );
      return;
    }
    const controller = new AbortController();
    this.controllers.set(id, controller);
    this.setJob(id, "running");
    this.setEvidenceStatus(evidence.id, "processing");
    const task = this.scheduler
      .schedule(
        `visual:${id}`,
        {
          priority: "background",
          estimatedMemoryBytes:
            this.options.estimatedMemoryBytes ?? 512 * 1024 * 1024,
          signal: controller.signal,
        },
        (signal) => this.provider.recognize(imagePath, signal),
      )
      .then(async (scheduled) => {
        if (scheduled.state === "deferred") {
          this.setJob(
            id,
            "deferred",
            "OCR deferred until local resources are available.",
          );
          this.setEvidenceStatus(evidence.id, "deferred");
          return;
        }
        const output = scheduled.value;
        if (controller.signal.aborted || this.closing) return;
        const result: OCRResult = {
          schemaVersion: "1.0",
          id: randomUUID(),
          evidenceId: evidence.id,
          sessionId: evidence.sessionId,
          artifactId: evidence.artifactId,
          extractedText: output.text.slice(0, 100_000),
          regions: output.regions.slice(0, 20_000),
          detectedEntities: extractVisualEntities(output.text),
          provider: this.provider.id,
          language: output.language,
          completedAt: new Date().toISOString(),
        };
        const repositoryMatches =
          (await this.options.mapRepositoryText?.(
            evidence.id,
            result.extractedText,
          )) ?? [];
        const previousText = this.previousCompletedText(evidence);
        const significance = scoreScreenshot({
          ...evidence.significance,
          visualDifference: evidence.significance.visualDifference,
          textDifference: textDifferencePercent(
            previousText,
            result.extractedText,
          ),
          applicationOrWindowChanged:
            evidence.significance.applicationOrWindowChanged,
          activeIdeFileChanged: evidence.significance.activeIdeFileChanged,
          manualBookmark: evidence.captureReason === "manual",
          threshold: evidence.significance.threshold,
        });
        const updated = VisualEvidenceSchema.parse({
          ...evidence,
          captureReason: significance.reason,
          significance,
          significanceScore: significance.score,
          extractedText: result.extractedText,
          detectedEntities: result.detectedEntities,
          repositoryMatches,
          processingStatus: "completed",
        });
        this.db
          .prepare(
            "INSERT OR REPLACE INTO ocr_results(id,evidence_id,session_id,artifact_id,result_json,completed_at) VALUES(?,?,?,?,?,?)",
          )
          .run(
            result.id,
            result.evidenceId,
            result.sessionId,
            result.artifactId,
            JSON.stringify(result),
            result.completedAt,
          );
        this.setJob(id, "completed");
        if (significance.shouldCapture) {
          this.saveEvidence(updated);
          await this.options.onSignificant?.(updated);
        } else {
          this.removeEvidence(evidence.id);
          await this.options.deleteCandidateArtifact?.(evidence.artifactId);
        }
      })
      .catch(async (error: unknown) => {
        if (controller.signal.aborted) return;
        const message =
          error instanceof Error ? error.message : "Local OCR failed.";
        this.setJob(id, "failed", message);
        await this.finalizeWithoutOCR(evidence, message);
      })
      .finally(() => {
        this.controllers.delete(id);
        this.tasks.delete(id);
      });
    this.tasks.set(id, task);
  }

  private async finalizeWithoutOCR(evidence: VisualEvidence, error: string) {
    const manual = evidence.captureReason === "manual";
    const significance = scoreScreenshot({
      ...evidence.significance,
      manualBookmark: manual,
    });
    if (significance.shouldCapture) {
      const updated = VisualEvidenceSchema.parse({
        ...evidence,
        significance,
        significanceScore: significance.score,
        processingStatus: "failed",
      });
      this.saveEvidence(updated);
      await this.options.onSignificant?.(updated);
    } else {
      this.removeEvidence(evidence.id);
      await this.options.deleteCandidateArtifact?.(evidence.artifactId);
    }
    if (error) this.setEvidenceStatus(evidence.id, "failed");
  }

  private previousCompletedText(evidence: VisualEvidence): string {
    const rows = this.db
      .prepare(
        "SELECT result_json FROM ocr_results WHERE session_id=? ORDER BY completed_at DESC LIMIT 10",
      )
      .all(evidence.sessionId) as { result_json: string }[];
    for (const row of rows) {
      const result = JSON.parse(row.result_json) as OCRResult;
      if (result.evidenceId !== evidence.id) return result.extractedText;
    }
    return "";
  }
  private getEvidence(id: string): VisualEvidence | undefined {
    const row = this.db
      .prepare("SELECT evidence_json FROM visual_evidence WHERE id=?")
      .get(id) as { evidence_json: string } | undefined;
    return row
      ? VisualEvidenceSchema.parse(JSON.parse(row.evidence_json))
      : undefined;
  }
  private saveEvidence(evidence: VisualEvidence) {
    this.db
      .prepare("UPDATE visual_evidence SET evidence_json=? WHERE id=?")
      .run(JSON.stringify(evidence), evidence.id);
  }
  private removeEvidence(id: string) {
    this.db.prepare("DELETE FROM ocr_results WHERE evidence_id=?").run(id);
    this.db.prepare("DELETE FROM ocr_jobs WHERE evidence_id=?").run(id);
    this.db.prepare("DELETE FROM visual_evidence WHERE id=?").run(id);
  }
  private setEvidenceStatus(
    id: string,
    status: VisualEvidence["processingStatus"],
  ) {
    const evidence = this.getEvidence(id);
    if (evidence)
      this.saveEvidence(
        VisualEvidenceSchema.parse({ ...evidence, processingStatus: status }),
      );
  }
  private setJob(id: string, status: OCRJob["status"], error?: string) {
    this.db
      .prepare("UPDATE ocr_jobs SET status=?,updated_at=?,error=? WHERE id=?")
      .run(status, new Date().toISOString(), error?.slice(0, 1000) ?? null, id);
  }
}

function toJob(row: OCRRow): OCRJob {
  return OCRJobSchema.parse({
    schemaVersion: "1.0",
    id: row.id,
    evidenceId: row.evidence_id,
    sessionId: row.session_id,
    artifactId: row.artifact_id,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.error ? { error: row.error } : {}),
  });
}
