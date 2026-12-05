import { describe, expect, it } from "vitest";
import {
  AudioChunkSchema,
  AudioTrackSchema,
  TranscriptSegmentSchema,
  TranscriptionJobCreateSchema,
} from "./audio";

const sessionId = "7e49cc26-8916-4c5e-80c2-3d2d39fb2b05";
describe("versioned audio contracts", () => {
  it("validates canonical track, chunk, and segment references", () => {
    const trackId = "a2b211e5-a76f-482d-bde9-f8162fd3bb01",
      artifactId = "02213a31-2406-4c3c-a6c1-52e3302c46a8";
    expect(
      AudioTrackSchema.parse({
        schemaVersion: "1.0",
        id: trackId,
        sessionId,
        source: "microphone",
        label: "Microphone",
        sampleRateHz: 16000,
        channels: 1,
        startedAt: new Date().toISOString(),
      }).sampleRateHz,
    ).toBe(16000);
    expect(
      AudioChunkSchema.parse({
        schemaVersion: "1.0",
        id: "8f57dd47-629f-4a4b-9f52-52a427d89e10",
        sessionId,
        trackId,
        artifactId,
        sequence: 0,
        startOffsetMs: 0,
        endOffsetMs: 3000,
        sampleRateHz: 16000,
        channels: 1,
        sha256: "a".repeat(64),
        byteLength: 96068,
      }).artifactId,
    ).toBe(artifactId);
    expect(
      TranscriptSegmentSchema.parse({
        schemaVersion: "1.0",
        id: "5b3a7d5f-2bb5-4790-8bf6-682bb967d610",
        sessionId,
        trackId,
        artifactId,
        startOffsetMs: 500,
        endOffsetMs: 1000,
        text: "Hello",
        status: "final",
        model: { provider: "mock", name: "fixture", version: "1" },
      }).text,
    ).toBe("Hello");
  });
  it("validates deferred and capture-only job requests", () => {
    expect(
      TranscriptionJobCreateSchema.parse({
        schemaVersion: "1.0",
        sessionId,
        mode: "capture-only",
        chunks: [],
      }).mode,
    ).toBe("capture-only");
  });
});
