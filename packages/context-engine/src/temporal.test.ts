import { describe, expect, it } from "vitest";
import { retrieveTemporalEvidence } from "./temporal";

describe("temporal evidence retrieval", () => {
  it("returns nearby screenshot and IDE events as candidates, not proof", () => {
    const result = retrieveTemporalEvidence(
      [
        {
          id: "far",
          source: "screen",
          type: "screenshot",
          sessionOffsetMs: 90_000,
        },
        {
          id: "ide",
          source: "ide",
          type: "ide.context.changed",
          sessionOffsetMs: 25_000,
        },
        {
          id: "screen",
          source: "screen",
          type: "screen.screenshot",
          sessionOffsetMs: 38_000,
        },
        {
          id: "audio",
          source: "microphone",
          type: "audio",
          sessionOffsetMs: 38_000,
        },
      ],
      { startOffsetMs: 30_000, endOffsetMs: 40_000 },
      { toleranceMs: 10_000 },
    );
    expect(result.map((item) => item.event.id)).toEqual(["screen", "ide"]);
    expect(result.every((item) => item.relationship === "candidate")).toBe(
      true,
    );
  });
});
