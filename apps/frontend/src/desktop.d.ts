import type { SessionTimelineEvent } from "@omi/contracts";

interface DesktopAgentConnection {
  readonly url: string;
  readonly token: string;
}
interface DesktopSessionInfo {
  readonly id: string;
  readonly title: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly status: "recording" | "stopped" | "interrupted";
}
interface DesktopCaptureSource {
  readonly id: string;
  readonly name: string;
  readonly kind: "screen" | "window";
}
interface OmiDesktopBridge {
  getStatus(): Promise<{
    agent: { state: string };
    session: DesktopSessionInfo | null;
    models: {
      provider: { available: boolean; providerId: string };
      models: readonly { id: string; local: boolean }[];
    } | null;
    hardware: {
      logicalCores: number;
      totalMemoryBytes: number;
      architecture: string;
    };
  }>;
  getAgentConnection(): Promise<DesktopAgentConnection | null>;
  startSession(title: string): Promise<DesktopSessionInfo>;
  stopSession(): Promise<DesktopSessionInfo | null>;
  deleteSession(sessionId: string): Promise<boolean>;
  setSessionRetention(sessionId: string, days: number): Promise<number>;
  getSessionRetention(sessionId: string): Promise<number>;
  getTimeline(sessionId: string): Promise<readonly SessionTimelineEvent[]>;
  getCaptureSources(): Promise<readonly DesktopCaptureSource[]>;
  captureScreenshot(sourceId: string): Promise<SessionTimelineEvent | null>;
  getDiskUsage(): Promise<{ bytes: number; root: string }>;
  requestAudioConsent(source: "microphone" | "system_audio"): Promise<boolean>;
  setAudioActive(active: boolean): Promise<boolean>;
  audioStopComplete(): Promise<boolean>;
  recordAudioLifecycle(event: unknown): Promise<boolean>;
  persistAudioChunk(chunk: unknown): Promise<{
    artifactId: string;
    sha256: string;
    byteLength: number;
    source: "microphone" | "system_audio";
    trackId: string;
    sequence: number;
    startOffsetMs: number;
    endOffsetMs: number;
  }>;
  getTranscriptionRuntime(): Promise<{
    schemaVersion: string;
    provider: string;
    available: boolean;
    model?: string;
    detail: string;
  }>;
  getTranscriptionSession(sessionId: string): Promise<{
    jobs: readonly any[];
    segments: readonly any[];
    revisions: readonly {
      segmentId: string;
      text: string;
      revisedAt: string;
    }[];
  }>;
  submitTranscription(request: unknown): Promise<{ job: any }>;
  retryTranscription(jobId: string): Promise<unknown>;
  reviseTranscript(segmentId: string, text: string): Promise<unknown>;
  readArtifact(artifactId: string): Promise<Uint8Array>;
  onStopRequested(listener: () => void): () => void;
}
declare global {
  interface Window {
    readonly omiDesktop?: OmiDesktopBridge;
  }
}
export {};
