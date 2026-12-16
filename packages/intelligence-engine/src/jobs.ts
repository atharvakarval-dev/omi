import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  IntelligenceJobSchema,
  EngineeringNotesPageSchema,
  AssistantJobSchema,
  AssistantRequestSchema,
  type AssistantJob,
  type AssistantRequest,
  type AssistantResponse,
  type AssistantExecution,
  type DiscussionAnalysisRequest,
  type EngineeringNote,
  type EngineeringNotesPage,
  type IntelligenceJob,
  type IntelligenceJobState,
  type AssistantActivity,
} from "@omi/contracts";
import type { IntelligenceEngine } from "./intelligence-engine";
import type { AssistantContext } from "./assistant";

export class IntelligenceJobStore {
  constructor(private readonly database: DatabaseSync) {
    database.exec(
      "CREATE TABLE IF NOT EXISTS intelligence_jobs(id TEXT PRIMARY KEY,state TEXT NOT NULL,request_json TEXT NOT NULL,notes_json TEXT NOT NULL,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)",
    );
    database.exec(
      "CREATE TABLE IF NOT EXISTS assistant_job_results(job_id TEXT PRIMARY KEY REFERENCES intelligence_jobs(id) ON DELETE CASCADE,result_json TEXT NOT NULL)",
    );
    database.exec(
      "CREATE TABLE IF NOT EXISTS assistant_activity(job_id TEXT NOT NULL REFERENCES intelligence_jobs(id) ON DELETE CASCADE,event_json TEXT NOT NULL)",
    );
    database
      .prepare(
        "UPDATE intelligence_jobs SET state='failed',error='The local agent stopped before this job completed.',updated_at=? WHERE state IN ('queued','running')",
      )
      .run(new Date().toISOString());
  }

  create(request: DiscussionAnalysisRequest): IntelligenceJob {
    return this.get(this.insert(request))!;
  }
  createAssistant(request: AssistantRequest): AssistantJob {
    return this.getAssistant(this.insert(request))!;
  }
  private insert(
    request: DiscussionAnalysisRequest | AssistantRequest,
  ): string {
    const now = new Date().toISOString();
    const id = randomUUID();
    this.database
      .prepare(
        "INSERT INTO intelligence_jobs(id,state,request_json,notes_json,error,created_at,updated_at) VALUES(?,'queued',?,'[]',NULL,?,?)",
      )
      .run(id, JSON.stringify(request), now, now);
    return id;
  }
  get(id: string): IntelligenceJob | undefined {
    const row = this.database
      .prepare(
        "SELECT id,state,notes_json,error,created_at,updated_at FROM intelligence_jobs WHERE id=? AND json_extract(request_json,'$.schemaVersion') IS NOT '2.0'",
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
  getAssistant(id: string): AssistantJob | undefined {
    const row = this.database
      .prepare(
        `
      SELECT job.id,job.state,job.error,job.created_at AS createdAt,job.updated_at AS updatedAt,r.result_json AS result
      FROM intelligence_jobs job LEFT JOIN assistant_job_results r ON r.job_id=job.id
      WHERE job.id=? AND json_extract(job.request_json,'$.schemaVersion')='2.0'
    `,
      )
      .get(id) as { result: string | null } | undefined;
    if (!row) return undefined;
    const { result, ...job } = row;
    const events = this.database
      .prepare(
        "SELECT event_json FROM assistant_activity WHERE job_id=? ORDER BY rowid LIMIT 24",
      )
      .all(id) as { event_json: string }[];
    return AssistantJobSchema.parse({
      ...job,
      schemaVersion: "2.0",
      response: null,
      execution: null,
      activity: events.map((event) => JSON.parse(event.event_json)),
      ...(result ? JSON.parse(result) : {}),
    });
  }
  appendActivity(jobId: string, event: AssistantActivity): void {
    this.database
      .prepare("INSERT INTO assistant_activity(job_id,event_json) VALUES(?,?)")
      .run(jobId, JSON.stringify(event));
  }
  assistantRequest(id: string): AssistantRequest | undefined {
    const row = this.database
      .prepare("SELECT request_json FROM intelligence_jobs WHERE id=?")
      .get(id) as { request_json: string } | undefined;
    if (!row) return undefined;
    const parsed = AssistantRequestSchema.safeParse(
      JSON.parse(row.request_json),
    );
    return parsed.success ? parsed.data : undefined;
  }
  completeAssistant(
    id: string,
    result: { response: AssistantResponse; execution: AssistantExecution },
  ): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database
        .prepare(
          "INSERT INTO assistant_job_results(job_id,result_json) VALUES(?,?)",
        )
        .run(id, JSON.stringify(result));
      const replies =
        result.response.kind === "compound"
          ? result.response.replies
          : [result.response];
      this.update(
        id,
        "completed",
        replies.flatMap((reply) =>
          reply.kind === "implementation_plan" ? reply.notes : [],
        ),
      );
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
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
    this.enqueue(job.id, async (signal) => {
      const result = await this.engine.analyze(request, signal);
      signal.throwIfAborted();
      this.store.update(
        job.id,
        result.deferred ? "deferred" : "completed",
        result.notes,
        result.deferred
          ? "Local memory is currently below the inference budget. Free memory and submit this discussion again."
          : null,
      );
    });
    return job;
  }
  submitAssistant(
    request: AssistantRequest,
    suppliedContext: Pick<
      AssistantContext,
      "transcript" | "meetingExcerpts" | "applyApprovedPatch"
    > = {},
  ): AssistantJob {
    const previous =
      request.previousJobId && this.store.getAssistant(request.previousJobId);
    const prior = previous && this.store.assistantRequest(previous.id);
    const sameScope =
      prior &&
      prior.repositoryIds.length === request.repositoryIds.length &&
      prior.repositoryIds.every((id) => request.repositoryIds.includes(id)) &&
      request.meetingSessionId === prior.meetingSessionId;
    const context: AssistantContext = {
      ...suppliedContext,
      ...(sameScope && previous
        ? {
            previousMessage: prior.message,
            previousResponse: previous.response ?? undefined,
            previousIntent: previous.execution?.intent,
          }
        : {}),
    };
    const job = this.store.createAssistant({
      ...request,
      approvedPatch: undefined,
    });
    this.enqueue(job.id, async (signal) => {
      const result = await this.engine.respond(
        request,
        {
          ...context,
          onActivity: (event) => this.store.appendActivity(job.id, event),
        },
        signal,
      );
      signal.throwIfAborted();
      this.store.completeAssistant(job.id, result);
    });
    return job;
  }
  getAssistant(id: string): AssistantJob | undefined {
    return this.store.getAssistant(id);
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
  private enqueue(
    id: string,
    work: (signal: AbortSignal) => Promise<void>,
  ): void {
    const controller = new AbortController();
    this.controllers.set(id, controller);
    queueMicrotask(() => void this.run(id, work, controller));
  }
  private async run(
    id: string,
    work: (signal: AbortSignal) => Promise<void>,
    controller: AbortController,
  ): Promise<void> {
    try {
      if (controller.signal.aborted) return;
      this.store.update(id, "running");
      await work(controller.signal);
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
