import { describe, expect, it } from "vitest";
import { RepositoryEngine } from "@omi/repository-engine";
import type { ContextFusionInput } from "./index";
import { ContextFusionEngine } from "./index";

const ids = {
  session: "550e8400-e29b-41d4-a716-446655440000",
  segment: "550e8400-e29b-41d4-a716-446655440001",
  track: "550e8400-e29b-41d4-a716-446655440002",
  artifact: "550e8400-e29b-41d4-a716-446655440003",
  ideEvent: "550e8400-e29b-41d4-a716-446655440004",
  repository: "550e8400-e29b-41d4-a716-446655440005",
  snapshot: "550e8400-e29b-41d4-a716-446655440006",
};
function input(text: string): ContextFusionInput {
  return {
    sessionId: ids.session,
    events: [
      {
        schemaVersion: "1.0",
        id: ids.ideEvent,
        sessionId: ids.session,
        source: "ide",
        type: "ide.context.changed",
        occurredAt: "2026-12-06T00:00:00.000Z",
        sessionOffsetMs: 2000,
        sequence: 0,
        repositoryId: ids.repository,
        snapshotId: ids.snapshot,
        payload: { activeFile: "src/App.tsx" },
      },
    ],
    revisions: [],
    visuals: [],
    transcripts: [
      {
        schemaVersion: "1.0",
        id: ids.segment,
        sessionId: ids.session,
        trackId: ids.track,
        artifactId: ids.artifact,
        startOffsetMs: 1000,
        endOffsetMs: 4000,
        text,
        status: "final",
        model: { provider: "fixture", name: "fixture", version: "1" },
      },
    ],
  };
}

describe("local context fusion", () => {
  it("creates a timestamped discussion with verifiable transcript provenance", () => {
    const repositories = new RepositoryEngine({ databasePath: ":memory:" });
    const engine = new ContextFusionEngine(
      repositories.getDatabase().getDb(),
      repositories.getDatabase(),
    );
    try {
      const result = engine.fuse(
        input("We should update the React component."),
      );
      expect(result.segments).toHaveLength(1);
      expect(result.segments[0]?.technical).toBe(true);
      expect(result.segments[0]?.startOffsetMs).toBe(1000);
      expect(result.evidence[0]?.transcriptSegmentId).toBe(ids.segment);
      expect(result.evidence[0]?.confidence).toBe("verified");
      expect(
        engine.fuse(input("We should update the React component.")).id,
      ).toBe(result.id);
      const reviewed = engine.editSegment(
        ids.session,
        result.segments[0]!.id,
        "Corrected: update the React component.",
      );
      expect(reviewed.revision).toBe(result.revision + 1);
      expect(reviewed.segments[0]?.manuallyEdited).toBe(true);
      expect(reviewed.evidence[0]?.excerpt).toBe(
        "We should update the React component.",
      );
      const split = engine.splitSegment(
        ids.session,
        reviewed.segments[0]!.id,
        reviewed.segments[0]!.transcript,
        18,
      );
      expect(split.segments).toHaveLength(2);
      const merged = engine.mergeSegments(ids.session, [
        split.segments[0]!.id,
        split.segments[1]!.id,
      ]);
      expect(merged.segments).toHaveLength(1);
      expect(merged.segments[0]?.manuallyEdited).toBe(true);
      expect(
        engine.latest(
          ids.session,
          engine.fingerprint(input("We should update the React component.")),
        )?.status,
      ).toBe("ready");
    } finally {
      repositories.close();
    }
  });

  it("keeps nearby screen evidence tentative and records capture gaps", () => {
    const repositories = new RepositoryEngine({ databasePath: ":memory:" });
    const engine = new ContextFusionEngine(
      repositories.getDatabase().getDb(),
      repositories.getDatabase(),
    );
    try {
      const base = input("We should update the React component.");
      const pkg = engine.fuse({
        ...base,
        events: [
          ...base.events,
          {
            schemaVersion: "1.0",
            id: "550e8400-e29b-41d4-a716-446655440007",
            sessionId: ids.session,
            source: "screen",
            type: "screen.screenshot",
            occurredAt: "2026-12-06T00:00:03.000Z",
            sessionOffsetMs: 3000,
            sequence: 1,
            payload: { localOnly: true },
          },
          {
            schemaVersion: "1.0",
            id: "550e8400-e29b-41d4-a716-446655440008",
            sessionId: ids.session,
            source: "microphone",
            type: "audio.capture.paused",
            occurredAt: "2026-12-06T00:00:05.000Z",
            sessionOffsetMs: 5000,
            sequence: 2,
            payload: { event: "paused" },
          },
          {
            schemaVersion: "1.0",
            id: "550e8400-e29b-41d4-a716-446655440009",
            sessionId: ids.session,
            source: "microphone",
            type: "audio.capture.resumed",
            occurredAt: "2026-12-06T00:00:15.000Z",
            sessionOffsetMs: 15000,
            sequence: 3,
            payload: { event: "resumed" },
          },
        ],
      });
      const screen = pkg.evidence.find((item) => item.source === "screenshot");
      expect(screen?.confidence).toBe("candidate");
      expect(pkg.gaps).toEqual([
        {
          startOffsetMs: 5000,
          endOffsetMs: 15000,
          source: "audio",
          reason: "paused",
        },
      ]);
      expect(pkg.status).toBe("incomplete");
    } finally {
      repositories.close();
    }
  });

  it("reports opposing decision phrasing as a human-review candidate", () => {
    const repositories = new RepositoryEngine({ databasePath: ":memory:" });
    const engine = new ContextFusionEngine(
      repositories.getDatabase().getDb(),
      repositories.getDatabase(),
    );
    try {
      const base = input(
        "We decided to ship the new billing export next sprint.",
      );
      const second = {
        ...base.transcripts[0]!,
        id: "550e8400-e29b-41d4-a716-446655440010",
        startOffsetMs: 130_000,
        endOffsetMs: 134_000,
        text: "We decided not to ship the new billing export next sprint.",
      };
      const pkg = engine.fuse({
        ...base,
        transcripts: [base.transcripts[0]!, second],
      });
      expect(pkg.conflicts).toHaveLength(1);
      expect(pkg.conflicts[0]?.resolved).toBe(false);
      expect(pkg.conflicts[0]?.description).toContain("human review");
    } finally {
      repositories.close();
    }
  });

  it("marks a package stale when source evidence changes and deletes it with the session", () => {
    const repositories = new RepositoryEngine({ databasePath: ":memory:" });
    const engine = new ContextFusionEngine(
      repositories.getDatabase().getDb(),
      repositories.getDatabase(),
    );
    try {
      engine.fuse(input("Change the endpoint."));
      expect(
        engine.latest(
          ids.session,
          engine.fingerprint(input("Change the route.")),
        )?.status,
      ).toBe("stale");
      engine.deleteSession(ids.session);
      expect(engine.latest(ids.session)).toBeUndefined();
    } finally {
      repositories.close();
    }
  });
});
