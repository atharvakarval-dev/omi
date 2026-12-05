import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { ResourceScheduler } from "@omi/model-runtime";
import type { VisualEvidence } from "@omi/contracts";
import { VisualEngine } from "./engine";

const evidenceId = "c8f4d80b-73f8-433e-8cb5-64837d5ecfe1";
const sessionId = "752bf777-c2ef-43fb-a726-a48274af9ed0";
const artifactId = "ae94f9f8-7975-4f27-8e28-07d66f39e7ad";

function makeEvidence(visualDifference: number): VisualEvidence {
  return {
    schemaVersion: "1.0",
    id: evidenceId,
    sessionId,
    artifactId,
    sessionOffsetMs: 4000,
    source: { type: "window", sourceName: "Client Dashboard" },
    sourceId: "window:12:0",
    captureReason: "visual_change",
    significance: {
      visualDifference,
      textDifference: 0,
      applicationOrWindowChanged: false,
      activeIdeFileChanged: false,
      manualBookmark: false,
      score: Math.round(visualDifference * 0.65),
      threshold: 55,
      shouldCapture: visualDifference * 0.65 >= 55,
      reason: "visual_change",
    },
    significanceScore: Math.round(visualDifference * 0.65),
    imageHash: "0123456789abcdef",
    detectedEntities: [],
    repositoryMatches: [],
    processingStatus: "pending",
  };
}

describe("durable visual OCR queue", () => {
  it("stores OCR output and finalizes significant screenshots with inferred matches", async () => {
    const db = new DatabaseSync(":memory:");
    const scheduler = new ResourceScheduler({
      availableMemory: () => 8 * 1024 ** 3,
    });
    const onSignificant = vi.fn();
    const mapRepositoryText = vi.fn(async () => []);
    const engine = new VisualEngine(
      db,
      scheduler,
      {
        id: "mock-ocr",
        health: async () => ({ available: true, detail: "Mock OCR ready" }),
        recognize: async () => ({
          text: "Client Management Add Client",
          regions: [],
          language: "eng",
        }),
      },
      () => "screenshot.png",
      { onSignificant, mapRepositoryText },
    );
    const job = await engine.submit(makeEvidence(90));
    await vi.waitFor(() =>
      expect(engine.getJob(job.id)?.status).toBe("completed"),
    );
    expect(engine.result(evidenceId)?.extractedText).toBe(
      "Client Management Add Client",
    );
    expect(onSignificant).toHaveBeenCalledOnce();
    expect(mapRepositoryText).toHaveBeenCalledWith(
      evidenceId,
      "Client Management Add Client",
    );
    expect(
      engine.listEvidence(sessionId)[0]?.significanceScore,
    ).toBeGreaterThanOrEqual(55);
    await engine.close();
    await scheduler.dispose();
    db.close();
  });

  it("discards an insignificant candidate and its local artifact", async () => {
    const db = new DatabaseSync(":memory:");
    const scheduler = new ResourceScheduler({
      availableMemory: () => 8 * 1024 ** 3,
    });
    const removeArtifact = vi.fn(async () => undefined);
    const engine = new VisualEngine(
      db,
      scheduler,
      {
        id: "mock-ocr",
        health: async () => ({ available: true, detail: "Mock OCR ready" }),
        recognize: async () => ({
          text: "Home dashboard",
          regions: [],
          language: "eng",
        }),
      },
      () => "candidate.png",
      { deleteCandidateArtifact: removeArtifact },
    );
    const job = await engine.submit(makeEvidence(0));
    await vi.waitFor(() => expect(engine.getJob(job.id)).toBeUndefined());
    expect(engine.listEvidence(sessionId)).toEqual([]);
    expect(removeArtifact).toHaveBeenCalledWith(artifactId);
    await engine.close();
    await scheduler.dispose();
    db.close();
  });

  it("defers on low memory and recovers interrupted jobs after restart", async () => {
    const db = new DatabaseSync(":memory:");
    let availableMemory = 0;
    const firstScheduler = new ResourceScheduler({
      availableMemory: () => availableMemory,
    });
    const provider = {
      id: "mock-ocr",
      health: async () => ({ available: true, detail: "Mock OCR ready" }),
      recognize: async () => ({
        text: "Client Management Add Client",
        regions: [],
        language: "eng",
      }),
    };
    const firstEngine = new VisualEngine(
      db,
      firstScheduler,
      provider,
      () => "screenshot.png",
    );
    const job = await firstEngine.submit(makeEvidence(90));
    await vi.waitFor(() =>
      expect(firstEngine.getJob(job.id)?.status).toBe("deferred"),
    );
    await firstEngine.close();
    await firstScheduler.dispose();

    db.prepare("UPDATE ocr_jobs SET status='running' WHERE id=?").run(job.id);
    availableMemory = 8 * 1024 ** 3;
    const recoveredScheduler = new ResourceScheduler({
      availableMemory: () => availableMemory,
    });
    const recoveredEngine = new VisualEngine(
      db,
      recoveredScheduler,
      provider,
      () => "screenshot.png",
    );
    await vi.waitFor(() =>
      expect(recoveredEngine.getJob(job.id)?.status).toBe("completed"),
    );
    expect(recoveredEngine.result(evidenceId)?.extractedText).toContain(
      "Client Management",
    );
    await recoveredEngine.close();
    await recoveredScheduler.dispose();
    db.close();
  });
});
