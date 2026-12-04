import { describe, expect, it } from "vitest";
import { EngineeringEventSchema } from "./events";

const ids = {
  workspaceId: "00000000-0000-4000-8000-000000000001",
  sessionId: "00000000-0000-4000-8000-000000000002",
};

describe("EngineeringEventSchema", () => {
  it("accepts a versioned IDE context event", () => {
    const result = EngineeringEventSchema.safeParse({
      id: "00000000-0000-4000-8000-000000000003",
      schemaVersion: "1.0",
      ...ids,
      source: "vscode",
      type: "ide.context.changed",
      sequence: 0,
      occurredAt: "2026-12-05T04:00:00.000Z",
      payload: { activeFile: "src/app.ts", isDirty: false },
    });
    expect(result.success).toBe(true);
  });

  it("rejects unsupported versions and oversized paths", () => {
    const result = EngineeringEventSchema.safeParse({
      id: "00000000-0000-4000-8000-000000000003",
      schemaVersion: "2.0",
      ...ids,
      source: "vscode",
      type: "ide.context.changed",
      sequence: 0,
      occurredAt: "2026-12-05T04:00:00.000Z",
      payload: { activeFile: "x".repeat(2049) },
    });
    expect(result.success).toBe(false);
  });

  it("requires uploaded artifacts for media events", () => {
    const result = EngineeringEventSchema.safeParse({
      id: "00000000-0000-4000-8000-000000000003",
      schemaVersion: "1.0",
      ...ids,
      source: "desktop",
      type: "audio.chunk.uploaded",
      sequence: 0,
      occurredAt: "2026-12-05T04:00:00.000Z",
      payload: { durationMs: 1000 },
    });
    expect(result.success).toBe(false);
  });
});
