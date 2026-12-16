import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  safeStorage,
  shell,
  Tray,
  nativeImage,
  session as electronSession,
} from "electron";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { LocalArtifactStore } from "@omi/artifact-store";
import {
  AudioCaptureEventSchema,
  AudioChunkSchema,
  AudioTrackSchema,
  VisualEvidenceSchema,
  VisualRepositoryMatchSchema,
  type ScreenCaptureEvent,
  type VisualEvidence,
  type SessionTimelineEvent,
} from "@omi/contracts";
import { profileHardware } from "@omi/model-runtime";
import { differenceHashFromBgra, scoreScreenshot } from "@omi/visual-engine";
import { AgentManager } from "./agent-manager";
import { DesktopSessionStore } from "./session-store";
import { ScreenMonitor, type ScreenFrame } from "./screen-monitor";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "omi",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);
const allowlistedOrigins =
  "omi://app,http://127.0.0.1:5173,http://localhost:5173";
let windowRef: BrowserWindow | undefined;
let tray: Tray | undefined;
let quitting = false;
let shutdownStarted = false;
let systemAudioArmed = false;
let audioActive = false;
let systemAudioArmTimer: NodeJS.Timeout | undefined;
let microphoneConsentGranted = false;
let microphoneConsentTimer: NodeJS.Timeout | undefined;
let quitWaitTimer: NodeJS.Timeout | undefined;
let agent: AgentManager;
let sessions: DesktopSessionStore;
let artifacts: LocalArtifactStore;
let screenMonitor: ScreenMonitor;

async function main(): Promise<void> {
  await app.whenReady();
  const dataDirectory = join(app.getPath("userData"), "data");
  await mkdir(dataDirectory, { recursive: true });
  const cliPath = app.isPackaged
    ? join(process.resourcesPath, "agent", "omi-agent.cjs")
    : resolve(app.getAppPath(), "../../apps/local-agent/dist/omi-agent.cjs");
  const omiDataDirectory = join(dataDirectory, "omi");
  agent = new AgentManager(cliPath, omiDataDirectory, allowlistedOrigins);
  sessions = new DesktopSessionStore(
    join(omiDataDirectory, "repository-index.sqlite"),
  );
  artifacts = new LocalArtifactStore(
    join(dataDirectory, "artifacts"),
    join(dataDirectory, "artifacts.sqlite"),
    configuredArtifactQuotaBytes(),
  );
  await artifacts.pruneExpired();
  await agent.start();
  electronSession.defaultSession.setPermissionCheckHandler(
    (contents, permission, _origin, details) => {
      if (contents !== windowRef?.webContents) return false;
      const permissionName = permission as string;
      const mediaTypes =
        (details as { mediaTypes?: string[] }).mediaTypes ?? [];
      if (permissionName === "media")
        return (
          (mediaTypes.includes("audio") && microphoneConsentGranted) ||
          (mediaTypes.length === 0 &&
            systemAudioArmed &&
            process.platform === "win32")
        );
      if (permissionName === "display-capture")
        return systemAudioArmed && process.platform === "win32";
      return false;
    },
  );
  electronSession.defaultSession.setPermissionRequestHandler(
    (contents, permission, callback, details) => {
      if (contents !== windowRef?.webContents) return callback(false);
      const permissionName = permission as string;
      const mediaTypes =
        (details as { mediaTypes?: string[] }).mediaTypes ?? [];
      if (
        permissionName === "media" &&
        mediaTypes.includes("audio") &&
        !mediaTypes.includes("video") &&
        microphoneConsentGranted
      ) {
        microphoneConsentGranted = false;
        if (microphoneConsentTimer) clearTimeout(microphoneConsentTimer);
        return callback(true);
      }
      if (
        permissionName === "display-capture" &&
        systemAudioArmed &&
        process.platform === "win32"
      )
        return callback(true);
      if (
        permissionName === "media" &&
        mediaTypes.length === 0 &&
        systemAudioArmed &&
        process.platform === "win32"
      )
        return callback(true);
      return callback(false);
    },
  );
  electronSession.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      if (
        !systemAudioArmed ||
        !request.audioRequested ||
        process.platform !== "win32"
      ) {
        callback({});
        return;
      }
      systemAudioArmed = false;
      if (systemAudioArmTimer) clearTimeout(systemAudioArmTimer);
      try {
        const sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: 0, height: 0 },
          fetchWindowIcons: false,
        });
        const screen = sources[0];
        if (!screen) {
          callback({});
          return;
        }
        callback({ video: screen, audio: "loopback" });
      } catch {
        callback({});
      }
    },
  );
  const agentConnection = agent.getConnection();
  if (agentConnection && safeStorage.isEncryptionAvailable())
    await writeFile(
      join(dataDirectory, "agent-credential.bin"),
      safeStorage.encryptString(agentConnection.token),
      { mode: 0o600 },
    );
  await protectProtocol();
  registerHandlers(dataDirectory);
  createWindow();
  createTray();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else windowRef?.show();
  });
  app.on("before-quit", (event) => {
    if (shutdownStarted) return;
    event.preventDefault();
    shutdownStarted = true;
    quitting = true;
    const screenActive = ["monitoring", "paused"].includes(
      screenMonitor?.status().state ?? "idle",
    );
    if (audioActive || screenActive) {
      windowRef?.webContents.send("desktop:stop-requested");
      quitWaitTimer = setTimeout(() => {
        audioActive = false;
        void completeQuit();
      }, 15_000);
    } else void completeQuit();
  });
}

function configuredArtifactQuotaBytes(): number {
  const megabytes = Number.parseInt(
    process.env.OMI_ARTIFACT_MAX_DISK_MB ?? "2048",
    10,
  );
  return Number.isSafeInteger(megabytes) &&
    megabytes >= 1 &&
    megabytes <= 102400
    ? megabytes * 1024 * 1024
    : 2 * 1024 * 1024 * 1024;
}

async function protectProtocol(): Promise<void> {
  const rendererRoot = resolve(app.getAppPath(), "dist/renderer");
  await protocol.handle("omi", async (request) => {
    try {
      const url = new URL(request.url);
      const decoded =
        decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
      const file = resolve(rendererRoot, decoded);
      const rel = relative(rendererRoot, file);
      if (
        isAbsolute(rel) ||
        rel === ".." ||
        rel.startsWith("..\\") ||
        rel.startsWith("../")
      )
        return new Response("Not found", { status: 404 });
      const source = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(source.headers);
      if (decoded === "index.html")
        headers.set(
          "Content-Security-Policy",
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'self'; frame-src 'none';",
        );
      return new Response(source.body, {
        status: source.status,
        statusText: source.statusText,
        headers,
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

function createWindow(): void {
  windowRef = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1000,
    minHeight: 680,
    show: false,
    backgroundColor: "#101318",
    webPreferences: {
      preload: join(app.getAppPath(), "dist/preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    },
  });
  if (process.platform !== "darwin") windowRef.removeMenu();
  windowRef.once("ready-to-show", () => windowRef?.show());
  windowRef.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  windowRef.webContents.on("will-navigate", (event, url) => {
    const allowed = process.env.ELECTRON_RENDERER_URL
      ? new URL(url).origin ===
        new URL(process.env.ELECTRON_RENDERER_URL).origin
      : url.startsWith("omi://app/");
    if (!allowed) event.preventDefault();
  });
  windowRef.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      windowRef?.hide();
    }
  });
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  if (rendererUrl) void windowRef.loadURL(rendererUrl);
  else void windowRef.loadURL("omi://app/index.html");
}

function createTray(): void {
  tray = new Tray(recordingTrayIcon(isCaptureActive()));
  updateCaptureIndicator();
  tray.on("double-click", () => windowRef?.show());
}

function isCaptureActive(): boolean {
  return audioActive || screenMonitor?.status().state === "monitoring";
}
function captureStatusLabel(): string {
  if (audioActive) return "● AUDIO RECORDING";
  const status = screenMonitor?.status().state;
  if (status === "monitoring") return "● SCREEN CAPTURE";
  if (status === "paused") return "SCREEN CAPTURE PAUSED";
  return "Capture is off";
}
function updateCaptureIndicator(): void {
  const active = isCaptureActive();
  tray?.setImage(recordingTrayIcon(active));
  tray?.setToolTip(
    active
      ? `Omi Engineering Memory — ${audioActive ? "AUDIO RECORDING" : "SCREEN CAPTURE"}`
      : "Omi Engineering Memory",
  );
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Omi", click: () => windowRef?.show() },
      {
        label: sessions.active() ? "Stop session" : "Start session",
        click: () => {
          if (sessions.active()) {
            windowRef?.show();
            windowRef?.webContents.send("desktop:stop-requested");
          } else sessions.start("Engineering session");
        },
      },
      { label: captureStatusLabel(), enabled: false },
      { type: "separator" },
      {
        label: "Quit Omi",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function registerHandlers(dataDirectory: string): void {
  screenMonitor = new ScreenMonitor({
    readSource: async (sourceId, kind, thumbnailSize) => {
      const sources = await desktopCapturer.getSources({
        types: [kind],
        thumbnailSize,
        fetchWindowIcons: false,
      });
      const source = sources.find((item) => item.id === sourceId);
      if (!source) return undefined;
      return {
        id: source.id,
        name: source.name,
        kind,
        image: source.thumbnail,
      } satisfies ScreenFrame;
    },
    activeIdeFile: (sessionId) => {
      const events = sessions.timeline(sessionId);
      for (let index = events.length - 1; index >= 0; index--) {
        const event = events[index]!;
        if (event.type !== "ide.context.changed") continue;
        const file = event.payload.activeFile;
        return typeof file === "string" ? file : "";
      }
      return "";
    },
    recordEvent: (captureEvent: ScreenCaptureEvent) => {
      const occurredAt = captureEvent.occurredAt;
      sessions.record({
        schemaVersion: "1.0",
        id: randomUUID(),
        sessionId: captureEvent.sessionId,
        source: "screen",
        type: `screen.capture.${captureEvent.event}`,
        occurredAt,
        sessionOffsetMs: captureEvent.sessionOffsetMs,
        sequence: sessions.timeline(captureEvent.sessionId).length,
        payload: { screenCaptureEvent: captureEvent, localOnly: true },
      });
    },
    persistCandidate: persistAutomaticScreenshot,
    onStatus: (status) => {
      updateCaptureIndicator();
      windowRef?.webContents.send("desktop:screen-status", status);
    },
    onError: (message) =>
      windowRef?.webContents.send("desktop:capture-error", message),
  });
  ipcMain.handle("desktop:status", async () => ({
    agent: agent.status(),
    session: sessions.active() ?? null,
    models: await agent.getModels().catch(() => null),
    hardware: await profileHardware(),
  }));
  ipcMain.handle("desktop:intelligence-models", () =>
    agentRequest("/api/v1/intelligence/models"),
  );
  ipcMain.handle("desktop:submit-discussion", (_event, input: unknown) =>
    agentRequest("/api/v1/intelligence/jobs", "POST", input),
  );
  ipcMain.handle("desktop:submit-assistant", (_event, input: unknown) =>
    agentRequest("/api/v2/intelligence/jobs", "POST", input),
  );
  ipcMain.handle("desktop:assistant-patch-preview", (_event, input: unknown) =>
    agentRequest("/api/v2/intelligence/patch-preview", "POST", input),
  );
  for (const action of ["preview", "approve"] as const) {
    ipcMain.handle(
      `desktop:implementation-${action}`,
      (_event, input: unknown) =>
        agentRequest(
          `/api/v2/implementation-executions/${action}`,
          "POST",
          input,
        ),
    );
  }
  ipcMain.handle(
    "desktop:implementation-by-note",
    (_event, jobId: unknown, noteId: unknown) => {
      if (
        typeof jobId !== "string" ||
        typeof noteId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(jobId) ||
        !/^[0-9a-f-]{36}$/i.test(noteId)
      )
        throw new Error("Invalid plan reference.");
      return agentRequest(
        `/api/v2/implementation-executions/by-note/${jobId}/${noteId}`,
      );
    },
  );
  ipcMain.handle(
    "desktop:implementation-status",
    (_event, id: unknown, after: unknown) => {
      if (
        typeof id !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(id) ||
        typeof after !== "number" ||
        !Number.isSafeInteger(after) ||
        after < 0
      )
        throw new Error("Invalid execution cursor.");
      return agentRequest(
        `/api/v2/implementation-executions/${id}?after=${after}`,
      );
    },
  );
  for (const action of ["cancel", "retry"] as const) {
    ipcMain.handle(
      `desktop:implementation-${action}`,
      (_event, id: unknown) => {
        if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
          throw new Error("Invalid execution ID.");
        return agentRequest(
          `/api/v2/implementation-executions/${id}/${action}`,
          "POST",
          {},
        );
      },
    );
  }
  for (const [channel, method, version] of [
    ["desktop:intelligence-job", "GET", "v1"],
    ["desktop:cancel-intelligence-job", "DELETE", "v1"],
    ["desktop:assistant-job", "GET", "v2"],
    ["desktop:cancel-assistant-job", "DELETE", "v2"],
  ] as const) {
    ipcMain.handle(channel, (_event, id: unknown) => {
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) {
        throw new Error("Invalid intelligence job ID.");
      }
      return agentRequest(`/api/${version}/intelligence/jobs/${id}`, method);
    });
  }
  for (const operation of ["directory", "search", "diff", "content"] as const) {
    ipcMain.handle(
      `desktop:explorer-${operation}`,
      (_event, input: unknown) => {
        if (
          !input ||
          typeof input !== "object" ||
          !("repositoryId" in input) ||
          typeof input.repositoryId !== "string" ||
          !/^[0-9a-f-]{36}$/i.test(input.repositoryId)
        ) {
          throw new Error("Invalid repository ID.");
        }
        return agentRequest(
          `/api/v1/repositories/${input.repositoryId}/explorer/${operation}`,
          "POST",
          input,
        );
      },
    );
  }
  ipcMain.handle("desktop:session-start", (_event, title: unknown) =>
    sessions.start(typeof title === "string" ? title : ""),
  );
  ipcMain.handle("desktop:session-stop", async () => {
    // Session teardown must stop any lingering monitor, even if it retained a stale session ID.
    await screenMonitor.stopAndWait();
    return sessions.stop() ?? null;
  });
  ipcMain.handle("desktop:audio-consent", async (_event, source: unknown) => {
    if (!sessions.active())
      throw new Error("Start an Omi session before recording audio.");
    if (source !== "microphone" && source !== "system_audio")
      throw new Error("Invalid audio source.");
    if (source === "system_audio" && process.platform !== "win32")
      throw new Error(
        "System audio capture is currently supported only on Windows.",
      );
    const consent = await dialog.showMessageBox(windowRef!, {
      type: "question",
      buttons: ["Allow recording", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title:
        source === "microphone"
          ? "Record microphone audio?"
          : "Record system audio?",
      message:
        source === "microphone"
          ? "Omi will record audio from the microphone you choose, store short audio chunks on this device, and may transcribe them locally. Recording remains visible until stopped."
          : "Omi will record all audio output from your Windows desktop, store short audio chunks on this device, and may transcribe them locally. This can include sounds from other applications. Recording remains visible until stopped.",
    });
    if (consent.response !== 0) return false;
    if (source === "system_audio") {
      systemAudioArmed = true;
      if (systemAudioArmTimer) clearTimeout(systemAudioArmTimer);
      systemAudioArmTimer = setTimeout(() => {
        systemAudioArmed = false;
      }, 30_000);
    } else {
      microphoneConsentGranted = true;
      if (microphoneConsentTimer) clearTimeout(microphoneConsentTimer);
      microphoneConsentTimer = setTimeout(() => {
        microphoneConsentGranted = false;
      }, 30_000);
    }
    return true;
  });
  ipcMain.handle("desktop:audio-stop-complete", () => {
    if (quitting && shutdownStarted) {
      if (quitWaitTimer) clearTimeout(quitWaitTimer);
      void completeQuit();
    }
    return true;
  });
  ipcMain.handle("desktop:audio-state", (_event, active: unknown) => {
    audioActive = active === true;
    updateCaptureIndicator();
    tray?.setToolTip(
      isCaptureActive()
        ? "Omi Engineering Memory — AUDIO RECORDING"
        : "Omi Engineering Memory",
    );
    if (tray)
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: "Open Omi", click: () => windowRef?.show() },
          {
            label: captureStatusLabel(),
            enabled: false,
          },
          {
            label: sessions.active() ? "Stop session" : "Start session",
            click: () => {
              if (sessions.active()) {
                windowRef?.show();
                windowRef?.webContents.send("desktop:stop-requested");
              } else sessions.start("Engineering session");
            },
          },
          { type: "separator" },
          {
            label: "Quit Omi",
            click: () => {
              quitting = true;
              app.quit();
            },
          },
        ]),
      );
    updateCaptureIndicator();
    return audioActive;
  });
  ipcMain.handle("desktop:audio-lifecycle", (_event, input: unknown) => {
    if (!input || typeof input !== "object")
      throw new Error("Invalid audio lifecycle event.");
    const data = input as {
      sessionId?: unknown;
      event?: unknown;
      trackId?: unknown;
      source?: unknown;
      message?: unknown;
      offsetMs?: unknown;
      gapDurationMs?: unknown;
    };
    const active = sessions.active();
    if (
      !active ||
      data.sessionId !== active.id ||
      typeof data.event !== "string"
    )
      throw new Error("Audio capture requires the active session.");
    const occurredAt = new Date().toISOString();
    const source =
      data.source === "microphone" || data.source === "system_audio"
        ? data.source
        : "manual";
    const audioEvent = AudioCaptureEventSchema.parse({
      schemaVersion: "1.0",
      event: data.event,
      sessionId: active.id,
      ...(typeof data.trackId === "string" ? { trackId: data.trackId } : {}),
      ...(source === "manual" ? {} : { source }),
      occurredAt,
      sessionOffsetMs:
        typeof data.offsetMs === "number" && Number.isSafeInteger(data.offsetMs)
          ? Math.max(0, data.offsetMs)
          : Math.max(0, Date.now() - Date.parse(active.startedAt)),
      ...(typeof data.message === "string"
        ? { message: data.message.slice(0, 500) }
        : {}),
      ...(typeof data.gapDurationMs === "number" &&
      Number.isSafeInteger(data.gapDurationMs) &&
      data.gapDurationMs > 0
        ? { gapDurationMs: Math.min(data.gapDurationMs, 60_000) }
        : {}),
    });
    const track =
      audioEvent.event === "started" && audioEvent.trackId && audioEvent.source
        ? AudioTrackSchema.parse({
            schemaVersion: "1.0",
            id: audioEvent.trackId,
            sessionId: active.id,
            source: audioEvent.source,
            label:
              audioEvent.source === "microphone"
                ? "Microphone"
                : "Windows system output",
            sampleRateHz: 16_000,
            channels: 1,
            startedAt: occurredAt,
          })
        : undefined;
    const seq = sessions.timeline(active.id).length;
    sessions.record({
      schemaVersion: "1.0",
      id: randomUUID(),
      sessionId: active.id,
      source,
      type: `audio.capture.${audioEvent.event}`,
      occurredAt,
      sessionOffsetMs: audioEvent.sessionOffsetMs,
      sequence: seq,
      payload: {
        ...(audioEvent.trackId ? { trackId: audioEvent.trackId } : {}),
        ...(audioEvent.message ? { message: audioEvent.message } : {}),
        ...(audioEvent.gapDurationMs
          ? { gapDurationMs: audioEvent.gapDurationMs }
          : {}),
        ...(track ? { track } : {}),
      },
    });
    return true;
  });
  ipcMain.handle("desktop:audio-chunk", async (_event, input: unknown) => {
    const active = sessions.active();
    if (!active || !input || typeof input !== "object")
      throw new Error("Audio chunk requires an active session.");
    const data = input as {
      sessionId?: unknown;
      source?: unknown;
      trackId?: unknown;
      sequence?: unknown;
      startOffsetMs?: unknown;
      endOffsetMs?: unknown;
      bytes?: unknown;
      silent?: unknown;
    };
    if (
      data.sessionId !== active.id ||
      (data.source !== "microphone" && data.source !== "system_audio") ||
      typeof data.trackId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(data.trackId) ||
      !Number.isSafeInteger(data.sequence) ||
      (data.sequence as number) < 0 ||
      !Number.isSafeInteger(data.startOffsetMs) ||
      (data.startOffsetMs as number) < 0 ||
      !Number.isSafeInteger(data.endOffsetMs) ||
      (data.endOffsetMs as number) <= (data.startOffsetMs as number) ||
      (data.endOffsetMs as number) > 24 * 60 * 60 * 1000
    )
      throw new Error("Audio chunk metadata is invalid.");
    const bytes =
      data.bytes instanceof Uint8Array
        ? Buffer.from(data.bytes)
        : Buffer.from([]);
    if (
      !bytes.length ||
      bytes.length > 200_000 ||
      bytes.toString("ascii", 0, 4) !== "RIFF" ||
      bytes.toString("ascii", 8, 12) !== "WAVE"
    )
      throw new Error("Audio chunks must be valid WAV files under 200 KB.");
    const capturedAt = new Date().toISOString();
    const retentionDays = Number(process.env.OMI_ARTIFACT_RETENTION_DAYS ?? 30);
    const retentionUntil =
      Number.isFinite(retentionDays) && retentionDays > 0
        ? new Date(
            Date.now() + Math.min(retentionDays, 3650) * 86400000,
          ).toISOString()
        : undefined;
    const artifact = await artifacts.store(bytes, {
      sessionId: active.id,
      capturedAt,
      mimeType: "audio/wav",
      source: data.source,
      ...(retentionUntil ? { retentionUntil } : {}),
    });
    const audioChunk = AudioChunkSchema.parse({
      schemaVersion: "1.0",
      id: randomUUID(),
      sessionId: active.id,
      trackId: data.trackId,
      artifactId: artifact.id,
      sequence: data.sequence,
      startOffsetMs: data.startOffsetMs,
      endOffsetMs: data.endOffsetMs,
      sampleRateHz: 16_000,
      channels: 1,
      sha256: artifact.sha256,
      byteLength: artifact.byteLength,
    });
    const event: SessionTimelineEvent = {
      schemaVersion: "1.0",
      id: randomUUID(),
      sessionId: active.id,
      source: data.source,
      type: "audio.chunk.persisted",
      occurredAt: capturedAt,
      sessionOffsetMs: data.startOffsetMs as number,
      sequence: sessions.timeline(active.id).length,
      artifactId: artifact.id,
      payload: {
        chunk: audioChunk,
        mimeType: "audio/wav",
        silent: data.silent === true,
        localOnly: true,
      },
    };
    sessions.record(event);
    return {
      artifactId: artifact.id,
      sha256: artifact.sha256,
      byteLength: artifact.byteLength,
      source: data.source,
      trackId: data.trackId,
      sequence: data.sequence,
      startOffsetMs: data.startOffsetMs,
      endOffsetMs: data.endOffsetMs,
    };
  });
  ipcMain.handle("desktop:transcription-runtime", async () =>
    agentRequest("/api/v1/transcription/runtime"),
  );
  ipcMain.handle(
    "desktop:transcription-session",
    async (_event, sessionId: unknown) => {
      if (typeof sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(sessionId))
        throw new Error("Invalid session ID.");
      return agentRequest(`/api/v1/sessions/${sessionId}/transcription`);
    },
  );
  ipcMain.handle("desktop:context-fusion-get", async (_event, id: unknown) => {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
      throw new Error("Invalid session ID.");
    return agentRequest(`/api/v1/sessions/${id}/context-fusion`);
  });
  ipcMain.handle(
    "desktop:context-fusion-build",
    async (_event, id: unknown) => {
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
        throw new Error("Invalid session ID.");
      return agentRequest(`/api/v1/sessions/${id}/context-fusion`, "POST", {
        schemaVersion: "1.0",
        sessionId: id,
        tokenBudget: 4000,
      });
    },
  );
  ipcMain.handle(
    "desktop:context-fusion-edit",
    async (_event, sessionId: unknown, segmentId: unknown, text: unknown) => {
      if (
        typeof sessionId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(sessionId) ||
        typeof segmentId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(segmentId) ||
        typeof text !== "string" ||
        text.length > 30_000
      )
        throw new Error("Invalid reviewed discussion.");
      return agentRequest(
        `/api/v1/sessions/${sessionId}/context-fusion/segments/${segmentId}`,
        "PUT",
        { text },
      );
    },
  );
  ipcMain.handle(
    "desktop:context-fusion-split",
    async (
      _event,
      sessionId: unknown,
      segmentId: unknown,
      text: unknown,
      splitAt: unknown,
    ) => {
      if (
        typeof sessionId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(sessionId) ||
        typeof segmentId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(segmentId) ||
        typeof text !== "string" ||
        text.length > 30_000 ||
        !Number.isSafeInteger(splitAt)
      )
        throw new Error("Invalid discussion split request.");
      return agentRequest(
        `/api/v1/sessions/${sessionId}/context-fusion/segments/${segmentId}/split`,
        "POST",
        { text, splitAt },
      );
    },
  );
  ipcMain.handle(
    "desktop:context-fusion-merge",
    async (_event, sessionId: unknown, segmentIds: unknown) => {
      if (
        typeof sessionId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(sessionId) ||
        !Array.isArray(segmentIds) ||
        segmentIds.length !== 2 ||
        !segmentIds.every(
          (id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id),
        )
      )
        throw new Error("Invalid discussion merge request.");
      return agentRequest(
        `/api/v1/sessions/${sessionId}/context-fusion/segments/merge`,
        "POST",
        { segmentIds },
      );
    },
  );
  ipcMain.handle(
    "desktop:context-fusion-analyze",
    async (_event, sessionId: unknown, segmentId: unknown) => {
      if (
        typeof sessionId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(sessionId) ||
        typeof segmentId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(segmentId)
      )
        throw new Error("Invalid discussion reference.");
      return agentRequest(
        `/api/v1/context-fusion/${sessionId}/analyze`,
        "POST",
        { segmentId },
      );
    },
  );
  ipcMain.handle(
    "desktop:context-fusion-open-file",
    async (_event, value: unknown) => {
      if (!value || typeof value !== "object")
        throw new Error("Invalid indexed source reference.");
      const item = value as Record<string, unknown>;
      if (
        item.confidence !== "verified" ||
        typeof item.repositoryId !== "string" ||
        typeof item.snapshotId !== "string" ||
        typeof item.relativePath !== "string"
      )
        throw new Error("Only verified source references can be opened.");
      const result = (await agentRequest(
        "/api/v1/repositories/open-file",
        "POST",
        {
          repositoryId: item.repositoryId,
          snapshotId: item.snapshotId,
          relativePath: item.relativePath,
        },
      )) as { path?: unknown };
      if (typeof result.path !== "string")
        throw new Error("The indexed source file is unavailable.");
      await openInEditor(result.path, item.startLine);
      return true;
    },
  );
  ipcMain.handle(
    "desktop:transcription-submit",
    async (_event, payload: unknown) =>
      agentRequest("/api/v1/transcription/jobs", "POST", payload),
  );
  ipcMain.handle("desktop:transcription-retry", async (_event, id: unknown) => {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
      throw new Error("Invalid transcription job ID.");
    return agentRequest(`/api/v1/transcription/jobs/${id}/retry`, "POST", {});
  });
  ipcMain.handle(
    "desktop:transcription-revise",
    async (_event, id: unknown, text: unknown) => {
      if (
        typeof id !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(id) ||
        typeof text !== "string" ||
        text.length > 20_000
      )
        throw new Error("Invalid transcript revision.");
      return agentRequest(
        `/api/v1/transcription/segments/${id}/revisions`,
        "POST",
        { text },
      );
    },
  );
  ipcMain.handle("desktop:read-artifact", async (_event, id: unknown) => {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
      throw new Error("Invalid artifact ID.");
    return artifacts.read(id);
  });
  ipcMain.handle("desktop:timeline", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || sessionId.length > 64)
      throw new Error("Invalid session ID.");
    return sessions.timeline(sessionId);
  });
  ipcMain.handle(
    "desktop:screen-monitor-start",
    async (
      _event,
      sourceId: unknown,
      intervalMs: unknown,
      threshold: unknown,
    ) => {
      const session = sessions.active();
      if (!session)
        throw new Error("Start a session before enabling screen capture.");
      if (
        typeof sourceId !== "string" ||
        sourceId.length > 256 ||
        !Number.isSafeInteger(intervalMs) ||
        !Number.isSafeInteger(threshold)
      )
        throw new Error("Invalid automatic capture settings.");
      const kind = sourceId.startsWith("screen:") ? "screen" : "window";
      const available = await desktopCapturer.getSources({
        types: [kind],
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false,
      });
      const selected = available.find((source) => source.id === sourceId);
      if (!selected)
        throw new Error("Choose an available screen or window first.");
      const consent = await dialog.showMessageBox(windowRef!, {
        type: "question",
        buttons: ["Allow automatic capture", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        title: "Allow automatic screen capture?",
        message: `Omi will sample only “${selected.name}” at the selected interval. It discards routine frames, saves significant screenshots on this device, and may run local OCR. You can pause or stop capture at any time.`,
      });
      if (consent.response !== 0) return screenMonitor.status();
      return screenMonitor.start(
        { id: session.id, startedAt: session.startedAt },
        {
          sourceId,
          sampleIntervalMs: intervalMs as number,
          significanceThreshold: threshold as number,
          minimumVisualDifference: 2,
          cooldownMs: 15_000,
          maxScreenshotsPerSession: 300,
        },
      );
    },
  );
  ipcMain.handle("desktop:screen-monitor-pause", () => {
    const session = sessions.active();
    if (!session) throw new Error("No active session is recording.");
    return screenMonitor.pause(session.id);
  });
  ipcMain.handle("desktop:screen-monitor-resume", () => {
    const session = sessions.active();
    if (!session) throw new Error("No active session is recording.");
    return screenMonitor.resume(session.id);
  });
  ipcMain.handle("desktop:screen-monitor-stop", async () => {
    const sessionId =
      screenMonitor.status().state === "idle"
        ? undefined
        : sessions.active()?.id;
    return screenMonitor.stopAndWait(sessionId);
  });
  ipcMain.handle("desktop:screen-monitor-status", () => screenMonitor.status());
  ipcMain.handle("desktop:visual-runtime", () =>
    agentRequest("/api/v1/visual/runtime"),
  );
  ipcMain.handle("desktop:visual-session", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(sessionId))
      throw new Error("Invalid visual session ID.");
    return agentRequest(`/api/v1/sessions/${sessionId}/visual`);
  });
  ipcMain.handle("desktop:ocr-retry", (_event, id: unknown) => {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
      throw new Error("Invalid OCR job ID.");
    return agentRequest(`/api/v1/visual/jobs/${id}/retry`, "POST", {});
  });
  ipcMain.handle("desktop:ocr-cancel", (_event, id: unknown) => {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
      throw new Error("Invalid OCR job ID.");
    return agentRequest(`/api/v1/visual/jobs/${id}/cancel`, "POST", {});
  });
  ipcMain.handle("desktop:engineering-notes", (_event, offset: unknown) => {
    if (
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    ) {
      throw new Error("Invalid notes offset.");
    }
    return agentRequest(`/api/v1/intelligence/notes?offset=${offset}`);
  });
  ipcMain.handle("desktop:local-repositories", async () => {
    const result = (await agentRequest("/api/v1/repositories")) as {
      repositories?: unknown;
    };
    if (!Array.isArray(result.repositories))
      throw new Error("The local agent returned an invalid repository list.");
    return result.repositories;
  });
  ipcMain.handle("desktop:add-repository", async () => {
    const selection = await dialog.showOpenDialog(windowRef!, {
      title: "Choose a project folder to connect",
      buttonLabel: "Index folder",
      properties: ["openDirectory"],
    });
    if (selection.canceled || !selection.filePaths[0]) return null;
    return agentRequest(
      "/api/v1/repositories/index",
      "POST",
      {
        rootPath: selection.filePaths[0],
      },
      10 * 60_000,
    );
  });
  ipcMain.handle(
    "desktop:open-explorer-file",
    async (_event, repositoryId: unknown, path: unknown, line: unknown) => {
      if (typeof repositoryId !== "string" || typeof path !== "string")
        throw new Error("Invalid repository file reference.");
      const result = (await agentRequest(
        `/api/v1/repositories/${encodeURIComponent(repositoryId)}/explorer/file`,
        "POST",
        {
          schemaVersion: "1.0",
          repositoryId,
          path,
          ...(typeof line === "number" ? { line } : {}),
        },
      )) as { path?: unknown };
      if (typeof result.path !== "string")
        throw new Error("The repository file is unavailable.");
      await openInEditor(result.path, line);
      return true;
    },
  );
  ipcMain.handle(
    "desktop:open-visual-match",
    async (_event, value: unknown) => {
      const parsed = VisualRepositoryMatchSchema.safeParse(value);
      if (!parsed.success) throw new Error("Invalid indexed source reference.");
      const result = (await agentRequest(
        "/api/v1/repositories/open-file",
        "POST",
        {
          repositoryId: parsed.data.repositoryId,
          snapshotId: parsed.data.snapshotId,
          relativePath: parsed.data.relativePath,
        },
      )) as { path?: unknown };
      if (typeof result.path !== "string")
        throw new Error("The indexed source file is unavailable.");
      await openInEditor(result.path, parsed.data.startLine);
      return true;
    },
  );
  ipcMain.handle(
    "desktop:session-delete",
    async (_event, sessionId: unknown) => {
      if (typeof sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(sessionId))
        throw new Error("Invalid session ID.");
      if (sessions.active()?.id === sessionId)
        throw new Error("Stop the active session before deleting it.");
      const existing = sessions.timeline(sessionId);
      if (!existing.length) throw new Error("Session was not found.");
      const consent = await dialog.showMessageBox(windowRef!, {
        type: "warning",
        buttons: ["Delete session and local audio", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        title: "Delete this session?",
        message:
          "This removes the session, transcript and its local audio artifacts when they are not referenced by another session. This cannot be undone.",
      });
      if (consent.response !== 0) return false;
      await agentRequest(
        `/api/v1/sessions/${sessionId}/transcription`,
        "DELETE",
      );
      await agentRequest(`/api/v1/sessions/${sessionId}/visual`, "DELETE");
      await agentRequest(
        `/api/v1/sessions/${sessionId}/context-fusion`,
        "DELETE",
      );
      for (const artifact of artifacts.list(sessionId))
        if (!sessions.hasArtifactReferenceOutside(artifact.id, sessionId))
          await artifacts.delete(artifact.id);
      const deleted = sessions.delete(sessionId);
      if (deleted) artifacts.clearSessionRetention(sessionId);
      return deleted;
    },
  );
  ipcMain.handle(
    "desktop:session-retention",
    (_event, sessionId: unknown, days: unknown) => {
      if (
        typeof sessionId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(sessionId) ||
        !Number.isSafeInteger(days)
      )
        throw new Error("Invalid session retention settings.");
      if (!sessions.timeline(sessionId).length)
        throw new Error("Session was not found.");
      return artifacts.setSessionRetention(sessionId, days as number);
    },
  );
  ipcMain.handle(
    "desktop:session-retention-get",
    (_event, sessionId: unknown) => {
      if (
        typeof sessionId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(sessionId) ||
        !sessions.timeline(sessionId).length
      )
        throw new Error("Invalid session ID.");
      const configured = Number.parseInt(
        process.env.OMI_ARTIFACT_RETENTION_DAYS ?? "30",
        10,
      );
      const fallback =
        Number.isSafeInteger(configured) && configured > 0
          ? Math.min(configured, 3650)
          : 0;
      return artifacts.getSessionRetention(sessionId, fallback);
    },
  );
  ipcMain.handle("desktop:capture-sources", async () => {
    if (!sessions.active())
      throw new Error("Start an Omi session before capturing a screen.");
    const consent = await dialog.showMessageBox(windowRef!, {
      type: "question",
      buttons: ["Continue", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: "Allow a screen preview?",
      message:
        "Omi will read available screen and window names to let you choose what to capture. No image is saved until you confirm the capture.",
    });
    if (consent.response !== 0) return [];
    const sources = await desktopCapturer.getSources({
      types: ["screen", "window"],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    });
    return sources.map((source) => ({
      id: source.id,
      name: source.name,
      kind: source.id.startsWith("screen:")
        ? ("screen" as const)
        : ("window" as const),
    }));
  });
  ipcMain.handle(
    "desktop:capture-screen",
    async (_event, sourceId: unknown) => {
      const session = sessions.active();
      if (!session)
        throw new Error("Start an Omi session before capturing a screen.");
      if (typeof sourceId !== "string" || sourceId.length > 256)
        throw new Error("Invalid capture source.");
      const consent = await dialog.showMessageBox(windowRef!, {
        type: "question",
        buttons: ["Capture screenshot", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        title: "Capture selected screen?",
        message:
          "This one-time screenshot will be stored on this device and added to the active session timeline.",
      });
      if (consent.response !== 0) return null;
      const sources = await desktopCapturer.getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: 1920, height: 1200 },
        fetchWindowIcons: false,
      });
      const source = sources.find((item) => item.id === sourceId);
      if (!source)
        throw new Error("That screen or window is no longer available.");
      const image = source.thumbnail;
      if (image.isEmpty())
        throw new Error("The selected screen returned an empty image.");
      const capturedAt = new Date().toISOString();
      const retentionDays = Number(
        process.env.OMI_ARTIFACT_RETENTION_DAYS ?? 30,
      );
      const retentionUntil =
        Number.isFinite(retentionDays) && retentionDays > 0
          ? new Date(
              Date.now() + Math.min(retentionDays, 3650) * 86400000,
            ).toISOString()
          : undefined;
      const artifact = await artifacts.store(image.toPNG(), {
        sessionId: session.id,
        capturedAt,
        mimeType: "image/png",
        source: "screen",
        ...(retentionUntil ? { retentionUntil } : {}),
      });
      const imageSize = image.getSize();
      const imageHash = differenceHashFromBgra(
        image.toBitmap(),
        imageSize.width,
        imageSize.height,
      );
      const sessionOffsetMs = Math.max(
        0,
        Date.parse(capturedAt) - Date.parse(session.startedAt),
      );
      const significance = scoreScreenshot({
        visualDifference: 100,
        manualBookmark: true,
      });
      const evidence = createVisualEvidence({
        sessionId: session.id,
        artifactId: artifact.id,
        sessionOffsetMs,
        sourceId: source.id,
        sourceName: source.name,
        sourceType: source.id.startsWith("screen:") ? "screen" : "window",
        imageHash,
        significance,
      });
      const event: SessionTimelineEvent = {
        schemaVersion: "1.0",
        id: randomUUID(),
        sessionId: session.id,
        source: "screen",
        type: "screen.screenshot",
        occurredAt: capturedAt,
        sessionOffsetMs,
        sequence: sessions.timeline(session.id).length,
        artifactId: artifact.id,
        payload: {
          sha256: artifact.sha256,
          mimeType: artifact.mimeType,
          byteLength: artifact.byteLength,
          sourceName: source.name,
          visualEvidence: evidence,
          localOnly: true,
        },
      };
      sessions.record(event);
      void agentRequest("/api/v1/visual/evidence", "POST", evidence).catch(
        (error: unknown) =>
          windowRef?.webContents.send(
            "desktop:capture-error",
            error instanceof Error
              ? `Screenshot saved; local OCR could not be queued: ${error.message}`
              : "Screenshot saved; local OCR could not be queued.",
          ),
      );
      return event;
    },
  );
  ipcMain.handle("desktop:open-artifact", async (_event, id: unknown) => {
    if (typeof id !== "string") throw new Error("Invalid artifact ID.");
    const artifact = artifacts.get(id);
    if (!artifact) throw new Error("Artifact not found.");
    return {
      id: artifact.id,
      mimeType: artifact.mimeType,
      byteLength: artifact.byteLength,
      capturedAt: artifact.capturedAt,
      sha256: artifact.sha256,
    };
  });
  ipcMain.handle("desktop:disk-usage", async () => ({
    bytes: await artifacts.diskUsageBytes(),
    root: join(dataDirectory, "artifacts"),
  }));
}

function recordingTrayIcon(recording: boolean) {
  const color = recording ? "#ef4444" : "#64748b";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12" fill="${color}"/><circle cx="16" cy="16" r="4" fill="#fff"/></svg>`;
  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
  );
}

function createVisualEvidence(input: {
  sessionId: string;
  artifactId: string;
  sessionOffsetMs: number;
  sourceId: string;
  sourceName: string;
  sourceType: "screen" | "window";
  imageHash: string;
  significance: ReturnType<typeof scoreScreenshot>;
}): VisualEvidence {
  return VisualEvidenceSchema.parse({
    schemaVersion: "1.0",
    id: randomUUID(),
    sessionId: input.sessionId,
    artifactId: input.artifactId,
    sessionOffsetMs: input.sessionOffsetMs,
    source: {
      type: input.sourceType,
      sourceName: input.sourceName,
      ...(input.sourceType === "window"
        ? { windowTitle: input.sourceName }
        : {}),
    },
    sourceId: input.sourceId,
    captureReason: input.significance.reason,
    significance: input.significance,
    significanceScore: input.significance.score,
    imageHash: input.imageHash,
    detectedEntities: [],
    repositoryMatches: [],
    processingStatus: "pending",
  });
}

async function persistAutomaticScreenshot(input: {
  session: { readonly id: string; readonly startedAt: string };
  source: {
    readonly type: "screen" | "window";
    readonly sourceName: string;
    readonly applicationName?: string;
    readonly windowTitle?: string;
  };
  sourceId: string;
  png: Uint8Array;
  imageHash: string;
  sessionOffsetMs: number;
  significance: ReturnType<typeof scoreScreenshot>;
}): Promise<void> {
  const capturedAt = new Date().toISOString();
  const retentionDays = Number(process.env.OMI_ARTIFACT_RETENTION_DAYS ?? 30);
  const retentionUntil =
    Number.isFinite(retentionDays) && retentionDays > 0
      ? new Date(
          Date.now() + Math.min(retentionDays, 3650) * 86_400_000,
        ).toISOString()
      : undefined;
  const artifact = await artifacts.store(input.png, {
    sessionId: input.session.id,
    capturedAt,
    mimeType: "image/png",
    source: "screen",
    ...(retentionUntil ? { retentionUntil } : {}),
  });
  const evidence = createVisualEvidence({
    sessionId: input.session.id,
    artifactId: artifact.id,
    sessionOffsetMs: input.sessionOffsetMs,
    sourceId: input.sourceId,
    sourceName: input.source.sourceName,
    sourceType: input.source.type,
    imageHash: input.imageHash,
    significance: input.significance,
  });
  try {
    await agentRequest("/api/v1/visual/evidence", "POST", evidence);
  } catch (error) {
    windowRef?.webContents.send(
      "desktop:capture-error",
      error instanceof Error
        ? `A screen candidate was saved locally but processing could not start: ${error.message}`
        : "A screen candidate was saved locally but processing could not start.",
    );
  }
}

async function openInEditor(path: string, line?: unknown): Promise<void> {
  const file = pathToFileURL(path);
  const target = file.host ? `//${file.host}${file.pathname}` : file.pathname;
  const location =
    typeof line === "number" && Number.isSafeInteger(line) && line > 0
      ? `:${line}:1`
      : "";
  await shell.openExternal(
    `vscode://file${target.startsWith("//") ? "/" : ""}${target}${location}`,
  );
}

async function agentRequest(
  path: string,
  method = "GET",
  body?: unknown,
  timeoutMs = 30_000,
): Promise<unknown> {
  const connection = await agent.start();
  const response = await fetch(new URL(path, connection.url), {
    method,
    headers: {
      Authorization: `Bearer ${connection.token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const result = (await response.json()) as { error?: string };
  if (!response.ok)
    throw new Error(
      result.error ?? `Local agent request failed (${response.status}).`,
    );
  return result;
}

async function shutdown(): Promise<void> {
  await screenMonitor?.stopAndWait().catch(() => undefined);
  await agent.stop().catch(() => undefined);
  artifacts.close();
  sessions.close();
  tray?.destroy();
}
async function completeQuit(): Promise<void> {
  await shutdown().finally(() => app.quit());
}
void main().catch((error: unknown) => {
  console.error(error);
  app.quit();
});
