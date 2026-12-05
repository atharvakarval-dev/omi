import type {
  AudioCaptureEvent,
  AudioChunk,
  AudioTrack,
  CaptureConsent,
  SessionTimelineEvent,
} from "@omi/contracts";

export type CaptureCapability =
  "microphone" | "system-audio" | "screen" | "window" | "manual";
export type CaptureState =
  | "idle"
  | "requesting-permission"
  | "ready"
  | "capturing"
  | "paused"
  | "stopped"
  | "failed";
export interface CaptureSession {
  readonly sessionId: string;
  readonly startedAt: string;
  readonly consents: readonly CaptureConsent[];
}
export interface CaptureResult {
  readonly events: readonly SessionTimelineEvent[];
  readonly stoppedAt: string;
}
export interface CaptureProviderStatus {
  readonly state: CaptureState;
  readonly capabilities: readonly CaptureCapability[];
  readonly detail?: string;
}

export interface CaptureProvider {
  readonly id: string;
  readonly capabilities: readonly CaptureCapability[];
  status(): CaptureProviderStatus;
  initialize(): Promise<CaptureProviderStatus>;
  start(session: CaptureSession): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<CaptureResult>;
  subscribe(listener: (event: SessionTimelineEvent) => void): () => void;
  dispose(): Promise<void>;
}

export interface CaptureSource {
  readonly id: string;
  readonly name: string;
  readonly kind: "screen" | "window";
  readonly thumbnailDataUrl: string;
}
export interface ManualScreenshotCapture {
  listSources(): Promise<readonly CaptureSource[]>;
  capture(sourceId: string, sessionId: string): Promise<SessionTimelineEvent>;
}

export interface AutomaticScreenCaptureConfiguration {
  readonly sourceId: string;
  readonly sampleIntervalMs: number;
  readonly significanceThreshold: number;
  readonly minimumVisualDifference: number;
  readonly cooldownMs: number;
  readonly maxScreenshotsPerSession: number;
}
export interface AutomaticScreenCaptureStatus {
  readonly state: "idle" | "monitoring" | "paused" | "source-unavailable";
  readonly source?: Omit<CaptureSource, "thumbnailDataUrl">;
  readonly sampleIntervalMs?: number;
  readonly lastCaptureOffsetMs?: number;
  readonly capturesInSession: number;
  readonly message?: string;
}
export interface AutomaticScreenCapture {
  start(
    sessionId: string,
    configuration: AutomaticScreenCaptureConfiguration,
  ): Promise<AutomaticScreenCaptureStatus>;
  pause(sessionId: string): Promise<AutomaticScreenCaptureStatus>;
  resume(sessionId: string): Promise<AutomaticScreenCaptureStatus>;
  stop(sessionId: string): Promise<AutomaticScreenCaptureStatus>;
  status(sessionId: string): Promise<AutomaticScreenCaptureStatus>;
  bookmark(sessionId: string): Promise<SessionTimelineEvent>;
}

export interface AudioCaptureConfiguration {
  readonly microphoneDeviceId?: string;
  readonly systemAudio: boolean;
  readonly processingMode: "live" | "deferred" | "capture-only";
  readonly chunkDurationMs: number;
  readonly originalRetention: "retain" | "transcription-only";
}
export interface AudioCaptureProvider extends CaptureProvider {
  readonly capabilities: readonly (CaptureCapability | "system-audio")[];
  startAudio(
    session: CaptureSession,
    configuration: AudioCaptureConfiguration,
  ): Promise<readonly AudioTrack[]>;
  pauseAudio(): Promise<void>;
  resumeAudio(): Promise<void>;
  stopAudio(): Promise<{
    readonly chunks: readonly AudioChunk[];
    readonly events: readonly AudioCaptureEvent[];
  }>;
}
