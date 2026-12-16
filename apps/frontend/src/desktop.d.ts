import type { SessionTimelineEvent } from "@omi/contracts";
import type {
  DiscussionAnalysisRequest,
  AssistantRequest,
  AssistantJob,
  ExplorerDiff,
  ExplorerContent,
  ExplorerDirectory,
  ExplorerDirectoryRequest,
  ExplorerFileRequest,
  ExplorerSearch,
  ExplorerSearchRequest,
  IntelligenceJob,
  EngineeringContextPackage,
  EngineeringNotesPage,
} from "@omi/contracts";
import type {
  OCRJob,
  VisualEvidence,
  VisualRepositoryMatch,
} from "@omi/contracts";
import type { AutomaticScreenCaptureStatus } from "@omi/capture-sdk";
import type { LocalAgentModels, LocalRepository } from "./api";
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
  getLocalRepositories(): Promise<LocalRepository[]>;
  listEngineeringNotes(offset: number): Promise<EngineeringNotesPage>;
  addRepository(): Promise<LocalRepository | null>;
  openExplorerFile(
    repositoryId: string,
    path: string,
    line?: number,
  ): Promise<boolean>;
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
  getLocalAgentModels(): Promise<LocalAgentModels>;
  submitDiscussionAnalysis(
    input: DiscussionAnalysisRequest,
  ): Promise<IntelligenceJob>;
  getIntelligenceJob(id: string): Promise<IntelligenceJob>;
  cancelIntelligenceJob(id: string): Promise<void>;
  submitAssistant(input: AssistantRequest): Promise<AssistantJob>;
  previewImplementation(input: unknown): Promise<unknown>;
  approveImplementation(input: unknown): Promise<unknown>;
  getImplementationByNote(jobId: string, noteId: string): Promise<unknown>;
  getImplementation(id: string, after: number): Promise<unknown>;
  cancelImplementation(id: string): Promise<unknown>;
  retryImplementation(id: string): Promise<unknown>;
  previewAssistantPatch(input: unknown): Promise<unknown>;
  getAssistantJob(id: string): Promise<AssistantJob>;
  cancelAssistantJob(id: string): Promise<void>;
  getExplorerDirectory(
    input: ExplorerDirectoryRequest,
  ): Promise<ExplorerDirectory>;
  searchExplorer(input: ExplorerSearchRequest): Promise<ExplorerSearch>;
  getExplorerDiff(input: ExplorerFileRequest): Promise<ExplorerDiff>;
  getExplorerContent(input: ExplorerFileRequest): Promise<ExplorerContent>;
  startSession(title: string): Promise<DesktopSessionInfo>;
  stopSession(): Promise<DesktopSessionInfo | null>;
  deleteSession(sessionId: string): Promise<boolean>;
  setSessionRetention(sessionId: string, days: number): Promise<number>;
  getSessionRetention(sessionId: string): Promise<number>;
  getTimeline(sessionId: string): Promise<readonly SessionTimelineEvent[]>;
  getCaptureSources(): Promise<readonly DesktopCaptureSource[]>;
  captureScreenshot(sourceId: string): Promise<SessionTimelineEvent | null>;
  startScreenMonitor(
    sourceId: string,
    sampleIntervalMs: number,
    significanceThreshold: number,
  ): Promise<AutomaticScreenCaptureStatus>;
  pauseScreenMonitor(): Promise<AutomaticScreenCaptureStatus>;
  resumeScreenMonitor(): Promise<AutomaticScreenCaptureStatus>;
  stopScreenMonitor(): Promise<AutomaticScreenCaptureStatus>;
  getScreenMonitorStatus(): Promise<AutomaticScreenCaptureStatus>;
  onScreenCaptureStatus(
    listener: (status: AutomaticScreenCaptureStatus) => void,
  ): () => void;
  onCaptureError(listener: (message: string) => void): () => void;
  getVisualRuntime(): Promise<{ available: boolean; detail: string }>;
  getVisualSession(sessionId: string): Promise<{
    jobs: readonly OCRJob[];
    evidence: readonly VisualEvidence[];
  }>;
  retryOcr(jobId: string): Promise<unknown>;
  cancelOcr(jobId: string): Promise<unknown>;
  openVisualMatch(match: VisualRepositoryMatch): Promise<boolean>;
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
  getContextFusion(
    sessionId: string,
  ): Promise<EngineeringContextPackage | null>;
  buildContextFusion(sessionId: string): Promise<EngineeringContextPackage>;
  editContextSegment(
    sessionId: string,
    segmentId: string,
    text: string,
  ): Promise<EngineeringContextPackage>;
  splitContextSegment(
    sessionId: string,
    segmentId: string,
    text: string,
    splitAt: number,
  ): Promise<EngineeringContextPackage>;
  mergeContextSegments(
    sessionId: string,
    segmentIds: readonly [string, string],
  ): Promise<EngineeringContextPackage>;
  analyzeContextSegment(
    sessionId: string,
    segmentId: string,
  ): Promise<{ id: string; state: string }>;
  openContextFile(candidate: unknown): Promise<boolean>;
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
