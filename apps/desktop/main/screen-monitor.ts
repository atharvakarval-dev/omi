import { randomUUID } from "node:crypto";
import type {
  AutomaticScreenCaptureConfiguration,
  AutomaticScreenCaptureStatus,
  CaptureSource,
} from "@omi/capture-sdk";
import type {
  ScreenCaptureEvent,
  ScreenSource,
  ScreenshotSignificance,
} from "@omi/contracts";
import {
  differenceHashFromBgra,
  scoreScreenshot,
  visualDifferencePercent,
} from "@omi/visual-engine";

export interface ScreenFrame {
  readonly id: string;
  readonly name: string;
  readonly kind: "screen" | "window";
  readonly image: {
    isEmpty(): boolean;
    toPNG(): Uint8Array;
    toBitmap(): Uint8Array;
    getSize(): { width: number; height: number };
  };
}
export interface ScreenMonitorSession {
  readonly id: string;
  readonly startedAt: string;
}
export interface ScreenMonitorOptions {
  readonly readSource: (
    sourceId: string,
    kind: "screen" | "window",
    thumbnailSize: { width: number; height: number },
  ) => Promise<ScreenFrame | undefined>;
  readonly activeIdeFile: (sessionId: string) => string | undefined;
  readonly recordEvent: (event: ScreenCaptureEvent) => void;
  readonly persistCandidate: (input: {
    session: ScreenMonitorSession;
    source: ScreenSource;
    sourceId: string;
    png: Uint8Array;
    imageHash: string;
    sessionOffsetMs: number;
    significance: ScreenshotSignificance;
  }) => Promise<void>;
  readonly onStatus?: (status: AutomaticScreenCaptureStatus) => void;
  readonly onError?: (message: string) => void;
  readonly minimumVisualDifference?: number;
  readonly candidateCooldownMs?: number;
}

/** Samples one user-authorised source and persists only bounded, significant candidates. */
export class ScreenMonitor {
  private session?: ScreenMonitorSession;
  private configuration?: AutomaticScreenCaptureConfiguration;
  private source?: ScreenFrame;
  private sourceName = "";
  private lastHash = "";
  private lastIdeFile = "";
  private lastCandidateAt = 0;
  private candidatesInSession = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private busy = false;
  private starting = false;
  private generation = 0;
  private state: AutomaticScreenCaptureStatus["state"] = "idle";
  private message?: string;

  constructor(private readonly options: ScreenMonitorOptions) {}

  async start(
    session: ScreenMonitorSession,
    configuration: AutomaticScreenCaptureConfiguration,
  ): Promise<AutomaticScreenCaptureStatus> {
    validateConfiguration(configuration);
    if (this.starting || this.state !== "idle")
      await this.stopAndWait(this.session?.id);
    const generation = ++this.generation;
    this.session = session;
    this.configuration = configuration;
    this.starting = true;
    this.candidatesInSession = 0;
    this.lastCandidateAt = 0;
    this.message = undefined;
    let frame: ScreenFrame | undefined;
    try {
      frame = await this.options.readSource(
        configuration.sourceId,
        sourceKind(configuration.sourceId),
        { width: 160, height: 100 },
      );
    } catch (error) {
      if (generation === this.generation) this.starting = false;
      throw error;
    }
    if (generation !== this.generation) return this.status();
    this.starting = false;
    if (!frame || frame.image.isEmpty())
      throw new Error("The selected screen or window is no longer available.");
    this.source = frame;
    this.sourceName = frame.name;
    this.lastHash = hashFrame(frame);
    this.lastIdeFile = this.options.activeIdeFile(session.id) ?? "";
    this.state = "monitoring";
    this.record("monitor_started", sourcePayload(frame));
    this.publish();
    this.schedule();
    return this.status();
  }

  pause(sessionId: string): AutomaticScreenCaptureStatus {
    this.assertSession(sessionId);
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.state === "monitoring") {
      this.state = "paused";
      this.record(
        "monitor_paused",
        this.source ? sourcePayload(this.source) : undefined,
      );
      this.publish();
    }
    return this.status();
  }

  resume(sessionId: string): AutomaticScreenCaptureStatus {
    this.assertSession(sessionId);
    if (this.state === "paused") {
      this.state = "monitoring";
      this.record(
        "monitor_resumed",
        this.source ? sourcePayload(this.source) : undefined,
      );
      this.publish();
      this.schedule();
    }
    return this.status();
  }

  stop(sessionId?: string): AutomaticScreenCaptureStatus {
    const captureIsActive =
      this.starting || this.state === "monitoring" || this.state === "paused";
    if (sessionId && captureIsActive && this.session?.id !== sessionId)
      throw new Error("The screen monitor belongs to another session.");
    this.generation++;
    this.starting = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.state === "monitoring" || this.state === "paused")
      this.record(
        "monitor_stopped",
        this.source ? sourcePayload(this.source) : undefined,
      );
    this.state = "idle";
    this.configuration = undefined;
    this.source = undefined;
    this.publish();
    return this.status();
  }

  async stopAndWait(sessionId?: string): Promise<AutomaticScreenCaptureStatus> {
    const status = this.stop(sessionId);
    while (this.busy) await new Promise((resolve) => setTimeout(resolve, 10));
    return status;
  }

  status(): AutomaticScreenCaptureStatus {
    return {
      state: this.state,
      ...(this.source
        ? {
            source: {
              id: this.source.id,
              name: this.source.name,
              kind: this.source.kind,
            } satisfies Omit<CaptureSource, "thumbnailDataUrl">,
          }
        : {}),
      ...(this.configuration
        ? { sampleIntervalMs: this.configuration.sampleIntervalMs }
        : {}),
      capturesInSession: this.candidatesInSession,
      ...(this.message ? { message: this.message } : {}),
    };
  }

  /** Exposed for deterministic tests and the scheduled sampling loop. */
  async sampleNow(): Promise<void> {
    if (
      this.state !== "monitoring" ||
      this.busy ||
      !this.configuration ||
      !this.session
    )
      return;
    this.busy = true;
    try {
      const frame = await this.options.readSource(
        this.configuration.sourceId,
        sourceKind(this.configuration.sourceId),
        { width: 160, height: 100 },
      );
      if (!frame || frame.image.isEmpty()) {
        this.state = "source-unavailable";
        this.message =
          "The selected capture source disappeared. Choose it again to resume.";
        this.record("source_unavailable", undefined, this.message);
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        this.publish();
        return;
      }
      const hash = hashFrame(frame);
      const visualDifference = visualDifferencePercent(this.lastHash, hash);
      const nameChanged = frame.name !== this.sourceName;
      const ideFile = this.options.activeIdeFile(this.session.id) ?? "";
      const ideChanged = Boolean(ideFile && ideFile !== this.lastIdeFile);
      this.source = frame;
      this.sourceName = frame.name;
      if (ideFile) this.lastIdeFile = ideFile;
      if (
        visualDifference <
          (this.configuration.minimumVisualDifference ??
            this.options.minimumVisualDifference ??
            2) &&
        !nameChanged &&
        !ideChanged
      )
        return;
      const now = Date.now();
      if (
        now - this.lastCandidateAt <
        Math.max(
          this.options.candidateCooldownMs ?? 5_000,
          this.configuration.cooldownMs,
        )
      )
        return;
      if (
        this.candidatesInSession >= this.configuration.maxScreenshotsPerSession
      ) {
        this.stop(this.session.id);
        this.message = "The per-session screenshot limit has been reached.";
        this.publish();
        return;
      }
      const candidate = await this.options.readSource(
        this.configuration.sourceId,
        frame.kind,
        { width: 1280, height: 800 },
      );
      if (!candidate || candidate.image.isEmpty()) {
        this.state = "source-unavailable";
        this.message =
          "The selected capture source disappeared before the screenshot was saved.";
        this.record("source_unavailable", undefined, this.message);
        this.publish();
        return;
      }
      const candidateHash = hashFrame(candidate);
      const finalDifference = visualDifferencePercent(
        this.lastHash,
        candidateHash,
      );
      const significance = scoreScreenshot({
        visualDifference: finalDifference,
        applicationOrWindowChanged: nameChanged,
        activeIdeFileChanged: ideChanged,
        threshold: this.configuration.significanceThreshold,
      });
      const source = sourcePayload(candidate);
      const sessionOffsetMs = Math.max(
        0,
        Date.now() - Date.parse(this.session.startedAt),
      );
      this.lastCandidateAt = now;
      this.candidatesInSession++;
      this.lastHash = candidateHash;
      await this.options.persistCandidate({
        session: this.session,
        source,
        sourceId: candidate.id,
        png: candidate.image.toPNG(),
        imageHash: candidateHash,
        sessionOffsetMs,
        significance,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Screen sampling failed.";
      this.options.onError?.(message);
    } finally {
      this.busy = false;
      this.schedule();
    }
  }

  private schedule() {
    if (this.state !== "monitoring" || !this.configuration) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(
      () => void this.sampleNow(),
      this.configuration.sampleIntervalMs,
    );
    this.timer.unref?.();
  }
  private record(
    event: ScreenCaptureEvent["event"],
    source?: ScreenSource,
    message?: string,
  ) {
    if (!this.session) return;
    const occurredAt = new Date().toISOString();
    this.options.recordEvent({
      schemaVersion: "1.0",
      id: randomUUID(),
      sessionId: this.session.id,
      occurredAt,
      sessionOffsetMs: Math.max(
        0,
        Date.parse(occurredAt) - Date.parse(this.session.startedAt),
      ),
      event,
      ...(source ? { source } : {}),
      ...(message ? { message: message.slice(0, 500) } : {}),
    });
  }
  private assertSession(sessionId: string) {
    if (!sessionId || this.session?.id !== sessionId)
      throw new Error("The screen monitor belongs to another session.");
  }
  private publish() {
    this.options.onStatus?.(this.status());
  }
}

function sourceKind(sourceId: string): "screen" | "window" {
  return sourceId.startsWith("screen:") ? "screen" : "window";
}
function sourcePayload(frame: ScreenFrame): ScreenSource {
  return {
    type: frame.kind,
    sourceName: frame.name.slice(0, 512),
    ...(frame.kind === "window"
      ? { windowTitle: frame.name.slice(0, 512) }
      : {}),
  };
}
function hashFrame(frame: ScreenFrame): string {
  const { width, height } = frame.image.getSize();
  if (!width || !height)
    throw new Error("The screen source returned an empty frame.");
  return differenceHashFromBgra(frame.image.toBitmap(), width, height);
}
function validateConfiguration(
  configuration: AutomaticScreenCaptureConfiguration,
) {
  if (
    !configuration.sourceId ||
    configuration.sourceId.length > 256 ||
    !Number.isSafeInteger(configuration.sampleIntervalMs) ||
    configuration.sampleIntervalMs < 1000 ||
    configuration.sampleIntervalMs > 30_000 ||
    !Number.isSafeInteger(configuration.significanceThreshold) ||
    configuration.significanceThreshold < 0 ||
    configuration.significanceThreshold > 100 ||
    !Number.isSafeInteger(configuration.minimumVisualDifference) ||
    configuration.minimumVisualDifference < 0 ||
    configuration.minimumVisualDifference > 100 ||
    !Number.isSafeInteger(configuration.cooldownMs) ||
    configuration.cooldownMs < 5000 ||
    configuration.cooldownMs > 300_000 ||
    !Number.isSafeInteger(configuration.maxScreenshotsPerSession) ||
    configuration.maxScreenshotsPerSession < 1 ||
    configuration.maxScreenshotsPerSession > 5000
  )
    throw new Error("The automatic screen capture settings are invalid.");
}
