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
  getTimeline(sessionId: string): Promise<readonly SessionTimelineEvent[]>;
  getCaptureSources(): Promise<readonly DesktopCaptureSource[]>;
  captureScreenshot(sourceId: string): Promise<SessionTimelineEvent | null>;
  getDiskUsage(): Promise<{ bytes: number; root: string }>;
}
declare global {
  interface Window {
    readonly omiDesktop?: OmiDesktopBridge;
  }
}
export {};
