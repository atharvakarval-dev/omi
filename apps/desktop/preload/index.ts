import { contextBridge, ipcRenderer } from "electron";
import type { SessionTimelineEvent } from "@omi/contracts";
import type { CaptureSource } from "@omi/capture-sdk";

const desktopApi = {
  getStatus: () => ipcRenderer.invoke("desktop:status"),
  getAgentConnection: () => ipcRenderer.invoke("desktop:agent-connection"),
  startSession: (title: string) =>
    ipcRenderer.invoke("desktop:session-start", title),
  stopSession: () => ipcRenderer.invoke("desktop:session-stop"),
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
};
contextBridge.exposeInMainWorld("omiDesktop", Object.freeze(desktopApi));
