import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  IntelligenceJobSchema,
  EngineeringNotesPageSchema,
  type DiscussionAnalysisRequest,
  type EngineeringNote,
  type EngineeringNotesPage,
  type IntelligenceJob,
  type IntelligenceJobState,
} from "@omi/contracts";
import type { IntelligenceEngine } from "./intelligence-engine";

export class IntelligenceJobStore {
  constructor(private readonly database: DatabaseSync) {
    database.exec(
      "CREATE TABLE IF NOT EXISTS intelligence_jobs(id TEXT PRIMARY KEY,state TEXT NOT NULL,request_json TEXT NOT NULL,notes_json TEXT NOT NULL,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)",
    );
    database
      .prepare(
        "UPDATE intelligence_jobs SET state='failed',error='The local agent stopped before this job completed.',updated_at=? WHERE state IN ('queued','running')",
      )
      .run(new Date().toISOString());
  }

  create(request: DiscussionAnalysisRequest): IntelligenceJob {
    const now = new Date().toISOString();
    const id = randomUUID();
    this.database
      .prepare(
        "INSERT INTO intelligence_jobs(id,state,request_json,notes_json,error,created_at,updated_at) VALUES(?,'queued',?,'[]',NULL,?,?)",
      )
      .run(id, JSON.stringify(request), now, now);
    return this.get(id)!;
  }
  get(id: string): IntelligenceJob | undefined {
    const row = this.database
      .prepare(
        "SELECT id,state,notes_json,error,created_at,updated_at FROM intelligence_jobs WHERE id=?",
      )
      .get(id) as
      | {
          id: string;
          state: IntelligenceJobState;
          notes_json: string;
          error: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return undefined;
    return IntelligenceJobSchema.parse({
      schemaVersion: "1.0",
      id: row.id,
      state: row.state,
      notes: JSON.parse(row.notes_json) as EngineeringNote[],
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }
  listNotes(offset: number): EngineeringNotesPage {
    const pageSize = 20;
    const rows = this.database
      .prepare(
        `SELECT note.value AS note_json
         FROM intelligence_jobs AS job, json_each(job.notes_json) AS note
         WHERE job.state = 'completed'
         ORDER BY job.created_at DESC, job.id DESC, note.key
         LIMIT ? OFFSET ?`,
      )
      .all(pageSize + 1, offset) as { note_json: string }[];
    return EngineeringNotesPageSchema.parse({
      schemaVersion: "1.0",
      notes: rows.slice(0, pageSize).map((row) => JSON.parse(row.note_json)),
      nextOffset: rows.length > pageSize ? offset + pageSize : null,
    });
  }
  update(
    id: string,
    state: IntelligenceJobState,
    notes?: readonly EngineeringNote[],
    error?: string | null,
  ): IntelligenceJob | undefined {
    this.database
      .prepare(
        "UPDATE intelligence_jobs SET state=?,notes_json=COALESCE(?,notes_json),error=?,updated_at=? WHERE id=?",
      )
      .run(
        state,
        notes ? JSON.stringify(notes) : null,
        error?.slice(0, 1000) ?? null,
        new Date().toISOString(),
        id,
      );
    return this.get(id);
  }
}

export class IntelligenceJobRunner {
  private readonly controllers = new Map<string, AbortController>();
  constructor(
    private readonly store: IntelligenceJobStore,
    private readonly engine: IntelligenceEngine,
  ) {}
  submit(request: DiscussionAnalysisRequest): IntelligenceJob {
    const job = this.store.create(request);
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    queueMicrotask(() => void this.run(job.id, request, controller));
    return job;
  }
  get(id: string): IntelligenceJob | undefined {
    return this.store.get(id);
  }
  listNotes(offset: number): EngineeringNotesPage {
    return this.store.listNotes(offset);
  }
  cancel(id: string): boolean {
    const controller = this.controllers.get(id);
    if (!controller) return false;
    controller.abort(new Error("Intelligence job cancelled."));
    this.store.update(id, "cancelled", undefined, "Cancelled by user.");
    return true;
  }
  private async run(
    id: string,
    request: DiscussionAnalysisRequest,
    controller: AbortController,
  ): Promise<void> {
    if (controller.signal.aborted) return;
    this.store.update(id, "running");
    try {
      const result = await this.engine.analyze(request, controller.signal);
      if (controller.signal.aborted) return;
      this.store.update(
        id,
        result.deferred ? "deferred" : "completed",
        result.notes,
        result.deferred
          ? "Local memory is currently below the inference budget. Free memory and submit this discussion again."
          : null,
      );
    } catch (error) {
      if (controller.signal.aborted)
        this.store.update(id, "cancelled", undefined, "Cancelled by user.");
      else
        this.store.update(
          id,
          "failed",
          undefined,
          error instanceof Error
            ? error.message
            : "Intelligence analysis failed.",
        );
    } finally {
      this.controllers.delete(id);
    }
  }
}
