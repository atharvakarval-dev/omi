import { contextBridge, ipcRenderer } from "electron";
import type { SessionTimelineEvent } from "@omi/contracts";
import type { CaptureSource } from "@omi/capture-sdk";

const desktopApi = {
  getStatus: () => ipcRenderer.invoke("desktop:status"),
  getAgentConnection: () => ipcRenderer.invoke("desktop:agent-connection"),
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
