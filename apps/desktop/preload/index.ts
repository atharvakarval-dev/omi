import { contextBridge, ipcRenderer } from "electron";
import type {
  DiscussionAnalysisRequest,
  AssistantRequest,
  ExplorerDirectoryRequest,
  ExplorerSearchRequest,
  ExplorerFileRequest,
  SessionTimelineEvent,
  VisualRepositoryMatch,
} from "@omi/contracts";
import type {
  AutomaticScreenCaptureStatus,
  CaptureSource,
} from "@omi/capture-sdk";

const desktopApi = {
  getLocalRepositories: () => ipcRenderer.invoke("desktop:local-repositories"),
  listEngineeringNotes: (offset: number) =>
    ipcRenderer.invoke("desktop:engineering-notes", offset),
  addRepository: () => ipcRenderer.invoke("desktop:add-repository"),
  openExplorerFile: (repositoryId: string, path: string, line?: number) =>
    ipcRenderer.invoke("desktop:open-explorer-file", repositoryId, path, line),
  getStatus: () => ipcRenderer.invoke("desktop:status"),
  getLocalAgentModels: () => ipcRenderer.invoke("desktop:intelligence-models"),
  submitDiscussionAnalysis: (input: DiscussionAnalysisRequest) =>
    ipcRenderer.invoke("desktop:submit-discussion", input),
  getIntelligenceJob: (id: string) =>
    ipcRenderer.invoke("desktop:intelligence-job", id),
  cancelIntelligenceJob: (id: string) =>
    ipcRenderer.invoke("desktop:cancel-intelligence-job", id),
  submitAssistant: (input: AssistantRequest) =>
    ipcRenderer.invoke("desktop:submit-assistant", input),
  previewImplementation: (input: unknown) =>
    ipcRenderer.invoke("desktop:implementation-preview", input),
  approveImplementation: (input: unknown) =>
    ipcRenderer.invoke("desktop:implementation-approve", input),
  getImplementationByNote: (jobId: string, noteId: string) =>
    ipcRenderer.invoke("desktop:implementation-by-note", jobId, noteId),
  getImplementation: (id: string, after: number) =>
    ipcRenderer.invoke("desktop:implementation-status", id, after),
  cancelImplementation: (id: string) =>
    ipcRenderer.invoke("desktop:implementation-cancel", id),
  retryImplementation: (id: string) =>
    ipcRenderer.invoke("desktop:implementation-retry", id),
  previewAssistantPatch: (input: unknown) =>
    ipcRenderer.invoke("desktop:assistant-patch-preview", input),
  getAssistantJob: (id: string) =>
    ipcRenderer.invoke("desktop:assistant-job", id),
  cancelAssistantJob: (id: string) =>
    ipcRenderer.invoke("desktop:cancel-assistant-job", id),
  getExplorerDirectory: (input: ExplorerDirectoryRequest) =>
    ipcRenderer.invoke("desktop:explorer-directory", input),
  searchExplorer: (input: ExplorerSearchRequest) =>
    ipcRenderer.invoke("desktop:explorer-search", input),
  getExplorerDiff: (input: ExplorerFileRequest) =>
    ipcRenderer.invoke("desktop:explorer-diff", input),
  getExplorerContent: (input: ExplorerFileRequest) =>
    ipcRenderer.invoke("desktop:explorer-content", input),
  startSession: (title: string) =>
    ipcRenderer.invoke("desktop:session-start", title),
  stopSession: () => ipcRenderer.invoke("desktop:session-stop"),
  deleteSession: (sessionId: string) =>
    ipcRenderer.invoke("desktop:session-delete", sessionId) as Promise<boolean>,
  setSessionRetention: (sessionId: string, days: number) =>
    ipcRenderer.invoke(
      "desktop:session-retention",
      sessionId,
      days,
    ) as Promise<number>,
  getSessionRetention: (sessionId: string) =>
    ipcRenderer.invoke(
      "desktop:session-retention-get",
      sessionId,
    ) as Promise<number>,
  getTimeline: (sessionId: string) =>
    ipcRenderer.invoke("desktop:timeline", sessionId) as Promise<
      readonly SessionTimelineEvent[]
    >,
  getCaptureSources: () =>
    ipcRenderer.invoke("desktop:capture-sources") as Promise<
      readonly Omit<CaptureSource, "thumbnailDataUrl">[]
    >,
  captureScreenshot: (sourceId: string) =>
    ipcRenderer.invoke(
      "desktop:capture-screen",
      sourceId,
    ) as Promise<SessionTimelineEvent | null>,
  startScreenMonitor: (
    sourceId: string,
    sampleIntervalMs: number,
    significanceThreshold: number,
  ) =>
    ipcRenderer.invoke(
      "desktop:screen-monitor-start",
      sourceId,
      sampleIntervalMs,
      significanceThreshold,
    ),
  pauseScreenMonitor: () => ipcRenderer.invoke("desktop:screen-monitor-pause"),
  resumeScreenMonitor: () =>
    ipcRenderer.invoke("desktop:screen-monitor-resume"),
  stopScreenMonitor: () => ipcRenderer.invoke("desktop:screen-monitor-stop"),
  getScreenMonitorStatus: () =>
    ipcRenderer.invoke("desktop:screen-monitor-status"),
  onScreenCaptureStatus: (
    listener: (status: AutomaticScreenCaptureStatus) => void,
  ) => {
    const callback = (
      _event: Electron.IpcRendererEvent,
      status: AutomaticScreenCaptureStatus,
    ) => listener(status);
    ipcRenderer.on("desktop:screen-status", callback);
    return () => ipcRenderer.removeListener("desktop:screen-status", callback);
  },
  onCaptureError: (listener: (message: string) => void) => {
    const callback = (_event: Electron.IpcRendererEvent, message: string) =>
      listener(message);
    ipcRenderer.on("desktop:capture-error", callback);
    return () => ipcRenderer.removeListener("desktop:capture-error", callback);
  },
  getVisualRuntime: () => ipcRenderer.invoke("desktop:visual-runtime"),
  getVisualSession: (sessionId: string) =>
    ipcRenderer.invoke("desktop:visual-session", sessionId),
  retryOcr: (jobId: string) => ipcRenderer.invoke("desktop:ocr-retry", jobId),
  cancelOcr: (jobId: string) => ipcRenderer.invoke("desktop:ocr-cancel", jobId),
  openVisualMatch: (match: VisualRepositoryMatch) =>
    ipcRenderer.invoke("desktop:open-visual-match", match) as Promise<boolean>,
  getDiskUsage: () => ipcRenderer.invoke("desktop:disk-usage"),
  requestAudioConsent: (source: "microphone" | "system_audio") =>
    ipcRenderer.invoke("desktop:audio-consent", source),
  setAudioActive: (active: boolean) =>
    ipcRenderer.invoke("desktop:audio-state", active),
  audioStopComplete: () => ipcRenderer.invoke("desktop:audio-stop-complete"),
  recordAudioLifecycle: (event: unknown) =>
    ipcRenderer.invoke("desktop:audio-lifecycle", event),
  persistAudioChunk: (chunk: unknown) =>
    ipcRenderer.invoke("desktop:audio-chunk", chunk),
  getTranscriptionRuntime: () =>
    ipcRenderer.invoke("desktop:transcription-runtime"),
  getTranscriptionSession: (sessionId: string) =>
    ipcRenderer.invoke("desktop:transcription-session", sessionId),
  getContextFusion: (sessionId: string) =>
    ipcRenderer.invoke("desktop:context-fusion-get", sessionId),
  buildContextFusion: (sessionId: string) =>
    ipcRenderer.invoke("desktop:context-fusion-build", sessionId),
  editContextSegment: (sessionId: string, segmentId: string, text: string) =>
    ipcRenderer.invoke(
      "desktop:context-fusion-edit",
      sessionId,
      segmentId,
      text,
    ),
  splitContextSegment: (
    sessionId: string,
    segmentId: string,
    text: string,
    splitAt: number,
  ) =>
    ipcRenderer.invoke(
      "desktop:context-fusion-split",
      sessionId,
      segmentId,
      text,
      splitAt,
    ),
  mergeContextSegments: (
    sessionId: string,
    segmentIds: readonly [string, string],
  ) =>
    ipcRenderer.invoke("desktop:context-fusion-merge", sessionId, segmentIds),
  analyzeContextSegment: (sessionId: string, segmentId: string) =>
    ipcRenderer.invoke("desktop:context-fusion-analyze", sessionId, segmentId),
  openContextFile: (candidate: unknown) =>
    ipcRenderer.invoke("desktop:context-fusion-open-file", candidate),
  submitTranscription: (request: unknown) =>
    ipcRenderer.invoke("desktop:transcription-submit", request),
  retryTranscription: (jobId: string) =>
    ipcRenderer.invoke("desktop:transcription-retry", jobId),
  reviseTranscript: (segmentId: string, text: string) =>
    ipcRenderer.invoke("desktop:transcription-revise", segmentId, text),
  readArtifact: (artifactId: string) =>
    ipcRenderer.invoke(
      "desktop:read-artifact",
      artifactId,
    ) as Promise<Uint8Array>,
  onStopRequested: (listener: () => void) => {
    const callback = () => listener();
    ipcRenderer.on("desktop:stop-requested", callback);
    return () => ipcRenderer.removeListener("desktop:stop-requested", callback);
  },
};
contextBridge.exposeInMainWorld("omiDesktop", Object.freeze(desktopApi));
