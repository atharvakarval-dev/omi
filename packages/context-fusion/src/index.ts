import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ContextFusionJobSchema,
  EngineeringContextPackageSchema,
  type ContextEvidence,
  type ContextFusionJob,
  type ContextGap,
  type DiscussionSegment,
  type EngineeringContextPackage,
  type EvidenceConflict,
  type SessionTimelineEvent,
  type TranscriptRevision,
  type TranscriptSegment,
  type VisualEvidence,
} from "@omi/contracts";
import { ContextEngine } from "@omi/context-engine";
import type { RepositoryDatabase } from "@omi/repository-engine";

export interface ContextFusionInput {
  readonly sessionId: string;
  readonly events: readonly SessionTimelineEvent[];
  readonly transcripts: readonly TranscriptSegment[];
  readonly revisions: readonly TranscriptRevision[];
  readonly visuals: readonly VisualEvidence[];
  readonly tokenBudget?: number;
}

/** Deterministic local correlation. Temporal links are candidates, never proof. */
export class ContextFusionEngine {
  private readonly context: ContextEngine;
  constructor(
    private readonly db: DatabaseSync,
    repositoryDb: RepositoryDatabase,
  ) {
    this.context = new ContextEngine(repositoryDb);
    db.exec(
      "CREATE TABLE IF NOT EXISTS context_fusion_schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL)",
    );
    const version = db
      .prepare(
        "SELECT MAX(version) AS version FROM context_fusion_schema_migrations",
      )
      .get() as { version: number | null };
    if ((version.version ?? 0) < 1) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec(
          "CREATE TABLE IF NOT EXISTS context_fusion_packages(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,revision INTEGER NOT NULL,source_fingerprint TEXT NOT NULL,package_json TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(session_id,revision));CREATE INDEX IF NOT EXISTS context_fusion_session ON context_fusion_packages(session_id,revision DESC);CREATE TABLE IF NOT EXISTS context_fusion_jobs(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,status TEXT NOT NULL,package_id TEXT,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);",
        );
        db.prepare(
          "INSERT INTO context_fusion_schema_migrations(version,applied_at) VALUES(1,?)",
        ).run(new Date().toISOString());
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
  }
  fuse(input: ContextFusionInput): EngineeringContextPackage {
    const tokenBudget = Math.max(
      512,
      Math.min(8000, input.tokenBudget ?? 4000),
    );
    const events = [...input.events].sort((a, b) => a.sequence - b.sequence);
    const transcripts = [...input.transcripts].sort(
      (a, b) => a.startOffsetMs - b.startOffsetMs,
    );
    const fingerprint = this.fingerprint(input);
    const previous = this.latest(input.sessionId);
    if (
      previous?.sourceFingerprint === fingerprint &&
      previous.tokenBudget === tokenBudget
    )
      return previous;
    const revisions = new Map<string, TranscriptRevision[]>();
    for (const item of input.revisions)
      revisions.set(item.segmentId, [
        ...(revisions.get(item.segmentId) ?? []),
        item,
      ]);
    for (const group of revisions.values())
      group.sort((a, b) => a.revisedAt.localeCompare(b.revisedAt));
    const segments = makeSegments(transcripts, revisions);
    const gaps = detectGaps(events);
    const evidence: ContextEvidence[] = [];
    const references: EngineeringContextPackage["references"] = [];
    const relationships: EngineeringContextPackage["relationships"] = [];
    const unresolved: string[] = transcripts.length
      ? []
      : ["No transcript segments are available for this session."];
    for (const segment of segments) {
      const attached: string[] = [];
      for (const item of transcripts) {
        if (
          item.endOffsetMs < segment.startOffsetMs ||
          item.startOffsetMs > segment.endOffsetMs
        )
          continue;
        const revision = revisions.get(item.id)?.at(-1),
          id = "transcript:" + item.id;
        evidence.push({
          id,
          source: "transcript",
          sourceId: item.id,
          sessionOffsetMs: item.startOffsetMs,
          endOffsetMs: item.endOffsetMs,
          relationship: "same_discussion",
          confidence: "verified",
          relevance: 1,
          excerpt: (revision?.text ?? item.text).slice(0, 2000),
          transcriptSegmentId: item.id,
          ...(revision ? { transcriptRevisionId: revision.id } : {}),
        });
        attached.push(id);
      }
      for (const event of events) {
        const bookmark =
          event.source === "manual" &&
          /bookmark/i.test(
            event.type + " " + String(event.payload.event ?? ""),
          );
        if (event.source !== "ide" && event.source !== "screen" && !bookmark)
          continue;
        const distance =
          event.sessionOffsetMs < segment.startOffsetMs
            ? segment.startOffsetMs - event.sessionOffsetMs
            : event.sessionOffsetMs > segment.endOffsetMs
              ? event.sessionOffsetMs - segment.endOffsetMs
              : 0;
        if (distance > 30_000) continue;
        const visual = event.payload.visualEvidence as
            VisualEvidence | undefined,
          id = "event:" + event.id;
        const file = pick(event.payload, [
            "activeFile",
            "filePath",
            "relativePath",
          ]),
          symbol = pick(event.payload, ["activeSymbol", "symbolName"]);
        evidence.push({
          id,
          source: bookmark
            ? "bookmark"
            : event.source === "ide"
              ? "ide"
              : event.source === "screen"
                ? "screenshot"
                : "timeline",
          sourceId: event.id,
          sessionOffsetMs: event.sessionOffsetMs,
          relationship: "temporal_candidate",
          confidence: "candidate",
          relevance: Math.max(0.15, 1 - distance / 60_000),
          ...(event.artifactId || visual?.artifactId
            ? { artifactId: event.artifactId ?? visual?.artifactId }
            : {}),
          ...(event.repositoryId ? { repositoryId: event.repositoryId } : {}),
          ...(event.snapshotId ? { snapshotId: event.snapshotId } : {}),
          ...(file ? { relativePath: file } : {}),
          ...(symbol ? { symbolName: symbol } : {}),
          ...(visual?.extractedText
            ? { excerpt: visual.extractedText.slice(0, 2000) }
            : {}),
        });
        attached.push(id);
        if (file)
          references.push({
            id: "ref:" + segment.id + ":" + hash(file),
            text: file,
            status: "resolved",
            candidates: [
              {
                ...(event.repositoryId
                  ? { repositoryId: event.repositoryId }
                  : {}),
                ...(event.snapshotId ? { snapshotId: event.snapshotId } : {}),
                relativePath: file,
                confidence: "inferred",
                evidenceIds: [id],
              },
            ],
          });
      }
      for (const visual of input.visuals) {
        if (
          visual.sessionOffsetMs < segment.startOffsetMs - 30_000 ||
          visual.sessionOffsetMs > segment.endOffsetMs + 30_000
        )
          continue;
        const id = "visual:" + visual.id;
        if (evidence.some((item) => item.id === id)) continue;
        evidence.push({
          id,
          source: "screenshot",
          sourceId: visual.id,
          sessionOffsetMs: visual.sessionOffsetMs,
          relationship: "temporal_candidate",
          confidence: "candidate",
          relevance:
            visual.sessionOffsetMs >= segment.startOffsetMs &&
            visual.sessionOffsetMs <= segment.endOffsetMs
              ? 0.9
              : 0.5,
          artifactId: visual.artifactId,
          ...(visual.extractedText
            ? { excerpt: visual.extractedText.slice(0, 2000) }
            : {}),
        });
        attached.push(id);
      }
      for (const entity of extractEntities(segment.transcript)) {
        const repoSnapshots = new Map<string, string>();
        for (const event of events)
          if (event.repositoryId && event.snapshotId)
            repoSnapshots.set(event.repositoryId, event.snapshotId);
        const matches = [...repoSnapshots].flatMap(
          ([repositoryId, snapshotId]) =>
            this.context.retrieve({
              schemaVersion: "1.0",
              query: entity,
              repositoryIds: [repositoryId],
              snapshotId,
              limit: 10,
            }).matches,
        );
        const candidates = matches.map((match) => ({
          repositoryId: match.repositoryId,
          snapshotId: match.snapshotId,
          relativePath: match.relativePath,
          ...(match.symbolId ? { symbolId: match.symbolId } : {}),
          ...(match.symbolName ? { symbolName: match.symbolName } : {}),
          confidence: match.confidence,
          evidenceIds: attached.slice(0, 10),
        }));
        references.push({
          id: "ref:" + segment.id + ":" + hash(entity),
          text: entity,
          status:
            candidates.length === 1
              ? "resolved"
              : candidates.length
                ? "ambiguous"
                : "unresolved",
          candidates: candidates.slice(0, 10),
        });
        if (candidates.length > 1)
          unresolved.push(
            "“" +
              entity +
              "” has multiple repository matches; choose the intended reference.",
          );
        else if (!candidates.length)
          unresolved.push(
            "Could not resolve “" +
              entity +
              "” to an indexed source reference.",
          );
      }
      if (
        !attached.some(
          (id) => id.startsWith("event:") || id.startsWith("visual:"),
        )
      )
        unresolved.push(
          "No screenshot or IDE context was available near discussion at " +
            segment.startOffsetMs +
            "ms.",
        );
      for (const id of attached)
        relationships.push({
          id: "rel:" + hash(segment.id + ":" + id),
          fromId: segment.id,
          toId: id,
          type: "same_discussion",
          confidence: id.startsWith("transcript:") ? "verified" : "candidate",
          evidenceIds: [id],
        });
    }
    const latest = this.db
      .prepare(
        "SELECT revision FROM context_fusion_packages WHERE session_id=? ORDER BY revision DESC LIMIT 1",
      )
      .get(input.sessionId) as { revision: number } | undefined;
    const now = new Date().toISOString();
    const conflicts = detectConflictCandidates(segments);
    const pkg = EngineeringContextPackageSchema.parse({
      schemaVersion: "1.0",
      id: randomUUID(),
      sessionId: input.sessionId,
      revision: (latest?.revision ?? 0) + 1,
      sourceFingerprint: fingerprint,
      status:
        unresolved.length || conflicts.length || gaps.length
          ? "incomplete"
          : "ready",
      segments,
      references,
      evidence: evidence
        .sort(
          (a, b) =>
            b.relevance - a.relevance || a.sessionOffsetMs - b.sessionOffsetMs,
        )
        .slice(0, 5000),
      relationships,
      conflicts,
      gaps,
      unresolved: [
        ...new Set([
          ...unresolved,
          ...conflicts.map((item) => item.description),
          ...gaps.map(
            (gap) =>
              "Capture " +
              gap.source +
              " " +
              gap.reason +
              " between " +
              gap.startOffsetMs +
              "ms and " +
              gap.endOffsetMs +
              "ms.",
          ),
        ]),
      ].slice(0, 500),
      estimatedTokens: segments.reduce(
        (sum, item) => sum + Math.ceil(item.transcript.length / 4),
        0,
      ),
      tokenBudget,
      createdAt: now,
      updatedAt: now,
    });
    this.persistPackage(pkg);
    return pkg;
  }
  fingerprint(input: ContextFusionInput): string {
    const events = [...input.events].sort((a, b) => a.sequence - b.sequence);
    const transcripts = [...input.transcripts].sort(
      (a, b) => a.startOffsetMs - b.startOffsetMs,
    );
    return hash(
      JSON.stringify({
        events,
        transcripts,
        revisions: input.revisions,
        visuals: input.visuals,
      }),
    );
  }
  latest(
    sessionId: string,
    currentFingerprint?: string,
  ): EngineeringContextPackage | undefined {
    const row = this.db
      .prepare(
        "SELECT package_json FROM context_fusion_packages WHERE session_id=? ORDER BY revision DESC LIMIT 1",
      )
      .get(sessionId) as { package_json: string } | undefined;
    if (!row) return undefined;
    const pkg = EngineeringContextPackageSchema.parse(
      JSON.parse(row.package_json),
    );
    return currentFingerprint && currentFingerprint !== pkg.sourceFingerprint
      ? { ...pkg, status: "stale" }
      : pkg;
  }
  editSegment(
    sessionId: string,
    segmentId: string,
    text: string,
  ): EngineeringContextPackage {
    const current = this.latest(sessionId);
    if (!current || current.status === "stale")
      throw new Error("A current context package is required before editing.");
    const content = text.trim();
    if (content.length < 1 || content.length > 30_000)
      throw new Error("Reviewed discussion must contain 1–30,000 characters.");
    const index = current.segments.findIndex((item) => item.id === segmentId);
    if (index < 0) throw new Error("Discussion segment was not found.");
    const previous = current.segments[index]!;
    const segment = {
      ...previous,
      transcript: content,
      summary: content.slice(0, 500),
      title: (content.match(/[^.!?\n]{8,160}/)?.[0] ?? previous.title).trim(),
      manuallyEdited: true,
    };
    const segments = [...current.segments];
    segments[index] = segment;
    const now = new Date().toISOString();
    const pkg = EngineeringContextPackageSchema.parse({
      ...current,
      id: randomUUID(),
      revision: current.revision + 1,
      segments,
      estimatedTokens: segments.reduce(
        (sum, item) => sum + Math.ceil(item.transcript.length / 4),
        0,
      ),
      updatedAt: now,
    });
    this.persistPackage(pkg);
    return pkg;
  }
  splitSegment(
    sessionId: string,
    segmentId: string,
    text: string,
    splitAt: number,
  ): EngineeringContextPackage {
    const current = this.latest(sessionId);
    if (!current || current.status === "stale")
      throw new Error("A current context package is required before editing.");
    const index = current.segments.findIndex((item) => item.id === segmentId);
    if (index < 0) throw new Error("Discussion segment was not found.");
    const content = text.trim();
    if (
      content.length < 12 ||
      content.length > 30_000 ||
      !Number.isInteger(splitAt) ||
      splitAt < 5 ||
      splitAt > content.length - 5
    )
      throw new Error("Place the split point inside the reviewed discussion.");
    const point = content.lastIndexOf(" ", splitAt);
    const cut = point > 0 ? point : splitAt;
    const previous = current.segments[index]!;
    const duration = previous.endOffsetMs - previous.startOffsetMs;
    const splitOffsetMs = Math.max(
      previous.startOffsetMs + 1,
      Math.min(
        previous.endOffsetMs - 1,
        previous.startOffsetMs + Math.round((duration * cut) / content.length),
      ),
    );
    const transcriptSplit = Math.max(
      1,
      Math.floor((previous.transcriptSegmentIds.length * cut) / content.length),
    );
    const revisionSplit = Math.floor(
      (previous.transcriptRevisionIds.length * cut) / content.length,
    );
    const leftText = content.slice(0, cut).trim(),
      rightText = content.slice(cut).trim();
    const left: DiscussionSegment = {
      ...previous,
      id: randomUUID(),
      endOffsetMs: splitOffsetMs,
      title: makeTitle(leftText, previous.title),
      summary: leftText.slice(0, 500),
      transcript: leftText,
      transcriptSegmentIds: previous.transcriptSegmentIds.slice(
        0,
        transcriptSplit,
      ),
      transcriptRevisionIds: previous.transcriptRevisionIds.slice(
        0,
        revisionSplit,
      ),
      manuallyEdited: true,
    };
    const right: DiscussionSegment = {
      ...previous,
      id: randomUUID(),
      startOffsetMs: splitOffsetMs,
      title: makeTitle(rightText, "Continued discussion"),
      summary: rightText.slice(0, 500),
      transcript: rightText,
      transcriptSegmentIds:
        previous.transcriptSegmentIds.slice(transcriptSplit),
      transcriptRevisionIds:
        previous.transcriptRevisionIds.slice(revisionSplit),
      manuallyEdited: true,
    };
    const segments = [...current.segments];
    segments.splice(index, 1, left, right);
    return this.persistManualSegments(current, segments);
  }
  mergeSegments(
    sessionId: string,
    segmentIds: readonly string[],
  ): EngineeringContextPackage {
    const current = this.latest(sessionId);
    if (!current || current.status === "stale")
      throw new Error("A current context package is required before editing.");
    if (segmentIds.length !== 2)
      throw new Error("Choose two adjacent discussions to merge.");
    const firstIndex = current.segments.findIndex(
      (item) => item.id === segmentIds[0],
    );
    const secondIndex = current.segments.findIndex(
      (item) => item.id === segmentIds[1],
    );
    if (firstIndex < 0 || secondIndex !== firstIndex + 1)
      throw new Error("Only adjacent discussions can be merged.");
    const first = current.segments[firstIndex]!,
      second = current.segments[secondIndex]!;
    const transcript = (first.transcript + " " + second.transcript).slice(
      0,
      30_000,
    );
    const merged: DiscussionSegment = {
      ...first,
      id: randomUUID(),
      endOffsetMs: second.endOffsetMs,
      title: makeTitle(transcript, first.title),
      summary: transcript.slice(0, 500),
      transcript,
      transcriptSegmentIds: [
        ...new Set([
          ...first.transcriptSegmentIds,
          ...second.transcriptSegmentIds,
        ]),
      ],
      transcriptRevisionIds: [
        ...new Set([
          ...first.transcriptRevisionIds,
          ...second.transcriptRevisionIds,
        ]),
      ],
      technical: first.technical || second.technical,
      manuallyEdited: true,
    };
    const segments = [...current.segments];
    segments.splice(firstIndex, 2, merged);
    return this.persistManualSegments(current, segments);
  }
  deleteSession(sessionId: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare("DELETE FROM context_fusion_jobs WHERE session_id=?")
        .run(sessionId);
      this.db
        .prepare("DELETE FROM context_fusion_packages WHERE session_id=?")
        .run(sessionId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private createJob(pkg: EngineeringContextPackage): ContextFusionJob {
    const now = new Date().toISOString(),
      job = ContextFusionJobSchema.parse({
        schemaVersion: "1.0",
        id: randomUUID(),
        sessionId: pkg.sessionId,
        status: "completed",
        packageId: pkg.id,
        createdAt: now,
        updatedAt: now,
      });
    this.db
      .prepare(
        "INSERT INTO context_fusion_jobs(id,session_id,status,package_id,created_at,updated_at) VALUES(?,?,?,?,?,?)",
      )
      .run(job.id, job.sessionId, job.status, pkg.id, now, now);
    return job;
  }
  private persistPackage(pkg: EngineeringContextPackage): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "INSERT INTO context_fusion_packages(id,session_id,revision,source_fingerprint,package_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          pkg.id,
          pkg.sessionId,
          pkg.revision,
          pkg.sourceFingerprint,
          JSON.stringify(pkg),
          pkg.createdAt,
          pkg.updatedAt,
        );
      this.createJob(pkg);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private persistManualSegments(
    current: EngineeringContextPackage,
    segments: DiscussionSegment[],
  ): EngineeringContextPackage {
    const now = new Date().toISOString();
    const relationships = segments.flatMap((segment) =>
      current.evidence
        .filter(
          (item) =>
            item.sessionOffsetMs >= segment.startOffsetMs - 30_000 &&
            item.sessionOffsetMs <= segment.endOffsetMs + 30_000,
        )
        .map((item) => ({
          id: "rel:" + hash(segment.id + ":" + item.id),
          fromId: segment.id,
          toId: item.id,
          type:
            item.source === "transcript" &&
            segment.transcriptSegmentIds.includes(
              item.transcriptSegmentId ?? "",
            )
              ? ("same_discussion" as const)
              : ("temporal_candidate" as const),
          confidence:
            item.source === "transcript" &&
            segment.transcriptSegmentIds.includes(
              item.transcriptSegmentId ?? "",
            )
              ? ("verified" as const)
              : ("candidate" as const),
          evidenceIds: [item.id],
        })),
    );
    const pkg = EngineeringContextPackageSchema.parse({
      ...current,
      id: randomUUID(),
      revision: current.revision + 1,
      segments,
      relationships,
      updatedAt: now,
    });
    this.persistPackage(pkg);
    return pkg;
  }
}
function makeSegments(
  items: readonly TranscriptSegment[],
  revisions: ReadonlyMap<string, readonly TranscriptRevision[]>,
): DiscussionSegment[] {
  const groups: TranscriptSegment[][] = [];
  for (const item of items) {
    const group = groups.at(-1),
      previous = group?.at(-1),
      text = revisions.get(item.id)?.at(-1)?.text ?? item.text;
    const boundary =
        /\b(new topic|next item|moving on|separately|different issue)\b/i.test(
          text,
        ),
      length = group?.reduce((sum, value) => sum + value.text.length, 0) ?? 0;
    if (
      !group ||
      !previous ||
      item.startOffsetMs - previous.endOffsetMs > 90_000 ||
      boundary ||
      length + text.length > 30_000
    )
      groups.push([item]);
    else group.push(item);
  }
  return groups.map((group) => {
    const text = group
      .map((item) => revisions.get(item.id)?.at(-1)?.text ?? item.text)
      .join(" ")
      .slice(0, 30_000);
    const technical =
      /\b(api|endpoint|component|function|class|file|frontend|backend|database|bug|code|repository|service|controller|typescript|react|nest|express|route|model|symbol|deploy|build|test)\b|[\w./-]+\.(tsx?|jsx?|json|css|py)/i.test(
        text,
      );
    return {
      id: randomUUID(),
      startOffsetMs: group[0]!.startOffsetMs,
      endOffsetMs: group.at(-1)!.endOffsetMs,
      title: (
        text.match(/[^.!?\n]{8,160}/)?.[0] ?? "Engineering discussion"
      ).trim(),
      summary: text.slice(0, 500),
      transcript: text,
      transcriptSegmentIds: group.map((item) => item.id),
      transcriptRevisionIds: group.flatMap((item) =>
        (revisions.get(item.id) ?? []).map((revision) => revision.id),
      ),
      technical,
      manuallyEdited: false,
    };
  });
}
function extractEntities(text: string): string[] {
  const found = new Set<string>(),
    patterns = [
      /\b(?:src|apps|packages|tests?)\/[\w./-]+\.(?:tsx?|jsx?|json|css|py)\b/g,
      /\b[A-Z][A-Za-z0-9]{2,}(?:Service|Controller|Component|Module|Provider|Client|Repository|Model)\b/g,
      /\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/[\w/:.-]+/g,
    ];
  for (const pattern of patterns)
    for (const match of text.matchAll(pattern)) found.add(match[0]);
  if (/\b(this|that|here|there|it|same file|that file)\b/i.test(text))
    found.add("Context-dependent reference (this/that/here)");
  return [...found].slice(0, 50);
}
function detectGaps(events: readonly SessionTimelineEvent[]): ContextGap[] {
  const gaps: ContextGap[] = [];
  for (let i = 0; i < events.length; i++) {
    const event = events[i]!,
      name = (
        event.type +
        " " +
        String(event.payload.event ?? "")
      ).toLowerCase();
    if (!/paused|discontinuity|source_unavailable/.test(name)) continue;
    const source: ContextGap["source"] =
      event.source === "screen" ? "screen" : "audio";
    const reason: ContextGap["reason"] = name.includes("discontinuity")
      ? "discontinuity"
      : name.includes("unavailable")
        ? "source_unavailable"
        : "paused";
    const declared = event.payload.gapDurationMs;
    const resumed = events
      .slice(i + 1)
      .find((item) =>
        (item.type + " " + String(item.payload.event ?? ""))
          .toLowerCase()
          .includes("resumed"),
      );
    const duration =
      typeof declared === "number" && declared > 0
        ? declared
        : resumed
          ? Math.max(0, resumed.sessionOffsetMs - event.sessionOffsetMs)
          : 0;
    gaps.push({
      startOffsetMs: event.sessionOffsetMs,
      endOffsetMs: event.sessionOffsetMs + duration,
      source,
      reason,
    });
  }
  return gaps.slice(0, 500);
}
function detectConflictCandidates(
  segments: readonly DiscussionSegment[],
): EvidenceConflict[] {
  const decisions = segments
    .map((segment) => ({
      segment,
      decision:
        /\b(decided|decision|approved|agreed|will|must|should|ship|defer)\b/i.test(
          segment.transcript,
        ),
      negative:
        /\b(not|never|don't|do not|won't|will not|reject|defer)\b/i.test(
          segment.transcript,
        ),
      terms: new Set(
        (
          segment.transcript.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) ?? []
        ).filter(
          (word) =>
            ![
              "decided",
              "decision",
              "approved",
              "agreed",
              "will",
              "must",
              "should",
              "ship",
              "defer",
              "not",
              "never",
              "dont",
              "does",
              "with",
              "from",
              "that",
              "this",
              "have",
              "then",
            ].includes(word),
        ),
      ),
    }))
    .filter((item) => item.decision);
  const conflicts: EvidenceConflict[] = [];
  for (let i = 0; i < decisions.length; i++)
    for (let j = i + 1; j < decisions.length; j++) {
      const a = decisions[i]!,
        b = decisions[j]!;
      if (a.negative === b.negative) continue;
      const overlap = [...a.terms].filter((word) => b.terms.has(word));
      if (overlap.length < 3) continue;
      conflicts.push({
        id: "conflict:" + hash(a.segment.id + ":" + b.segment.id),
        kind: "conflict",
        description:
          "Possible conflicting decision about “" +
          overlap.slice(0, 5).join(" ") +
          "”; this is a lexical candidate and needs human review.",
        evidenceIds: [
          ...a.segment.transcriptSegmentIds
            .slice(0, 5)
            .map((id) => "transcript:" + id),
          ...b.segment.transcriptSegmentIds
            .slice(0, 5)
            .map((id) => "transcript:" + id),
        ].slice(0, 20),
        resolved: false,
      });
    }
  return conflicts.slice(0, 500);
}
function pick(
  value: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys)
    if (typeof value[key] === "string" && value[key])
      return value[key] as string;
  return undefined;
}
function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
function makeTitle(text: string, fallback: string): string {
  return (text.match(/[^.!?\n]{8,160}/)?.[0] ?? fallback).trim();
}
