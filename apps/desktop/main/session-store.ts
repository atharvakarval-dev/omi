import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  SessionTimelineEventSchema,
  type SessionTimelineEvent,
} from "@omi/contracts";

export interface DesktopSession {
  readonly id: string;
  readonly title: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly status: "recording" | "stopped" | "interrupted";
}
export class DesktopSessionStore {
  private readonly database: DatabaseSync;
  constructor(path: string) {
    mkdirSync(dirname(resolve(path)), { recursive: true });
    this.database = new DatabaseSync(path);
    this.database.exec(
      "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,title TEXT NOT NULL,started_at TEXT NOT NULL,ended_at TEXT,status TEXT NOT NULL); CREATE TABLE IF NOT EXISTS timeline_events(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,sequence INTEGER NOT NULL,event_json TEXT NOT NULL,UNIQUE(session_id,sequence));",
    );
    const now = new Date().toISOString();
    this.database
      .prepare(
        "UPDATE sessions SET status='interrupted',ended_at=? WHERE status='recording'",
      )
      .run(now);
  }
  start(title: string): DesktopSession {
    if (!title.trim() || title.length > 120)
      throw new Error("Session title must be between 1 and 120 characters.");
    if (this.active()) throw new Error("An Omi session is already recording.");
    const session = {
      id: randomUUID(),
      title: title.trim(),
      startedAt: new Date().toISOString(),
      endedAt: null,
      status: "recording" as const,
    };
    this.database
      .prepare(
        "INSERT INTO sessions(id,title,started_at,status) VALUES(?,?,?,'recording')",
      )
      .run(session.id, session.title, session.startedAt);
    this.append(this.event(session, "session.started", {}));
    return session;
  }
  active(): DesktopSession | undefined {
    return this.database
      .prepare(
        "SELECT id,title,started_at as startedAt,ended_at as endedAt,status FROM sessions WHERE status='recording' ORDER BY started_at DESC LIMIT 1",
      )
      .get() as DesktopSession | undefined;
  }
  stop(): DesktopSession | undefined {
    const session = this.active();
    if (!session) return undefined;
    const endedAt = new Date().toISOString();
    this.append(this.event(session, "session.stopped", {}));
    this.database
      .prepare("UPDATE sessions SET status='stopped',ended_at=? WHERE id=?")
      .run(endedAt, session.id);
    return { ...session, endedAt, status: "stopped" };
  }
  record(event: SessionTimelineEvent): SessionTimelineEvent {
    const parsed = SessionTimelineEventSchema.parse(event);
    if (
      !this.database
        .prepare("SELECT id FROM sessions WHERE id=?")
        .get(parsed.sessionId)
    )
      throw new Error("Timeline session does not exist.");
    this.append(parsed);
    return parsed;
  }
  timeline(sessionId: string): readonly SessionTimelineEvent[] {
    return (
      this.database
        .prepare(
          "SELECT event_json FROM timeline_events WHERE session_id=? ORDER BY sequence",
        )
        .all(sessionId) as { event_json: string }[]
    ).map((row) =>
      SessionTimelineEventSchema.parse(JSON.parse(row.event_json)),
    );
  }
  hasArtifactReferenceOutside(artifactId: string, sessionId: string): boolean {
    const rows = this.database
      .prepare("SELECT event_json FROM timeline_events WHERE session_id<>?")
      .all(sessionId) as { event_json: string }[];
    return rows.some((row) => {
      try {
        return (
          (JSON.parse(row.event_json) as { artifactId?: unknown })
            .artifactId === artifactId
        );
      } catch {
        return false;
      }
    });
  }
  delete(sessionId: string): boolean {
    if (this.active()?.id === sessionId)
      throw new Error("Stop the active session before deleting it.");
    return (
      this.database.prepare("DELETE FROM sessions WHERE id=?").run(sessionId)
        .changes > 0
    );
  }
  close(): void {
    this.database.close();
  }
  private append(event: SessionTimelineEvent): void {
    this.database
      .prepare(
        "INSERT INTO timeline_events(id,session_id,sequence,event_json) VALUES(?,?,?,?)",
      )
      .run(event.id, event.sessionId, event.sequence, JSON.stringify(event));
  }
  private event(
    session: DesktopSession,
    type: string,
    payload: Record<string, unknown>,
  ): SessionTimelineEvent {
    const sequence = Number(
      (
        this.database
          .prepare(
            "SELECT COALESCE(MAX(sequence),-1)+1 AS n FROM timeline_events WHERE session_id=?",
          )
          .get(session.id) as { n: number }
      ).n,
    );
    const occurredAt = new Date().toISOString();
    return {
      schemaVersion: "1.0",
      id: randomUUID(),
      sessionId: session.id,
      source: "manual",
      type,
      occurredAt,
      sessionOffsetMs: Math.max(
        0,
        Date.parse(occurredAt) - Date.parse(session.startedAt),
      ),
      sequence,
      payload,
    };
  }
}
