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
} from "electron";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { LocalArtifactStore } from "@omi/artifact-store";
import type { SessionTimelineEvent } from "@omi/contracts";
import { profileHardware } from "@omi/model-runtime";
import { AgentManager } from "./agent-manager";
import { DesktopSessionStore } from "./session-store";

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
let agent: AgentManager;
let sessions: DesktopSessionStore;
let artifacts: LocalArtifactStore;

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
  );
  await agent.start();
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
    void shutdown().finally(() => app.quit());
  });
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
  tray = new Tray(nativeImage.createEmpty());
  tray.setToolTip("Omi Engineering Memory");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Omi", click: () => windowRef?.show() },
      {
        label: sessions.active() ? "Stop session" : "Start session",
        click: () => {
          if (sessions.active()) sessions.stop();
          else sessions.start("Engineering session");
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
  tray.on("double-click", () => windowRef?.show());
}

function registerHandlers(dataDirectory: string): void {
  ipcMain.handle("desktop:status", async () => ({
    agent: agent.status(),
    session: sessions.active() ?? null,
    models: await agent.getModels().catch(() => null),
    hardware: await profileHardware(),
  }));
  ipcMain.handle(
    "desktop:agent-connection",
    () => agent.getConnection() ?? null,
  );
  ipcMain.handle("desktop:session-start", (_event, title: unknown) =>
    sessions.start(typeof title === "string" ? title : ""),
  );
  ipcMain.handle("desktop:session-stop", () => sessions.stop() ?? null);
  ipcMain.handle("desktop:timeline", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || sessionId.length > 64)
      throw new Error("Invalid session ID.");
    return sessions.timeline(sessionId);
  });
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
      const event: SessionTimelineEvent = {
        schemaVersion: "1.0",
        id: randomUUID(),
        sessionId: session.id,
        source: "screen",
        type: "screen.screenshot",
        occurredAt: capturedAt,
        sessionOffsetMs: Math.max(
          0,
          Date.parse(capturedAt) - Date.parse(session.startedAt),
        ),
        sequence: sessions.timeline(session.id).length,
        artifactId: artifact.id,
        payload: {
          sha256: artifact.sha256,
          mimeType: artifact.mimeType,
          byteLength: artifact.byteLength,
          sourceName: source.name,
          localOnly: true,
        },
      };
      sessions.record(event);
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

async function shutdown(): Promise<void> {
  await agent.stop().catch(() => undefined);
  artifacts.close();
  sessions.close();
  tray?.destroy();
}
void main().catch((error: unknown) => {
  console.error(error);
  app.quit();
});
