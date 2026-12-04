import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isAbsolute, relative, sep } from "node:path";
import { indexRepository, registerRepository } from "@omi/local-agent";
import { createIdeContextEvent } from "./event";

const execFileAsync = promisify(execFile);
const SECRET_TOKEN = "omi.installationToken";
const WORKSPACE_ID = "omi.workspaceId";
const REPOSITORY_ID = "omi.repositoryId";
const SESSION_ID = "omi.sessionId";
let sequence = 0;
let active = false;
let pending = Promise.resolve();

function apiUrl(): string {
  return vscode.workspace
    .getConfiguration("omi")
    .get<string>("apiUrl", "http://127.0.0.1:4000")
    .replace(/\/$/, "");
}
async function token(
  context: vscode.ExtensionContext,
): Promise<string | undefined> {
  return context.secrets.get(SECRET_TOKEN);
}
async function request<T>(
  context: vscode.ExtensionContext,
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const bearer = await token(context);
  const workspaceId = context.globalState.get<string>(WORKSPACE_ID);
  if (!bearer || !workspaceId)
    throw new Error("Configure Omi and set your workspace ID first.");
  const response = await fetch(apiUrl() + "/api/v1" + path, {
    method,
    headers: {
      Authorization: "Bearer " + bearer,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok)
    throw new Error("Omi API request failed (" + response.status + ").");
  return (await response.json()) as T;
}
function currentRepository() {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) throw new Error("Open a repository folder in VS Code first.");
  return folder;
}

export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  context.subscriptions.push(
    vscode.commands.registerCommand("omi.configure", async () => {
      const installationToken = await vscode.window.showInputBox({
        title: "Omi installation token",
        password: true,
        ignoreFocusOut: true,
      });
      if (!installationToken) return;
      const workspaceId = await vscode.window.showInputBox({
        title: "Omi workspace ID",
        prompt: "UUID from the installation setup output",
        ignoreFocusOut: true,
      });
      if (!workspaceId) return;
      await context.secrets.store(SECRET_TOKEN, installationToken.trim());
      await context.globalState.update(WORKSPACE_ID, workspaceId.trim());
      vscode.window.showInformationMessage(
        "Omi connection saved in VS Code SecretStorage.",
      );
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("omi.connectRepository", async () => {
      try {
        const folder = currentRepository();
        const index = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "Indexing repository locally...",
          },
          () => indexRepository(folder.uri.fsPath),
        );
        let remoteUrl: string | undefined;
        try {
          remoteUrl = (
            await execFileAsync(
              "git",
              ["-C", folder.uri.fsPath, "remote", "get-url", "origin"],
              { timeout: 3000 },
            )
          ).stdout.trim();
        } catch {
          /* local-only repository */
        }
        const bearer = await token(context);
        if (!bearer) throw new Error("Configure Omi first.");
        const repository = await registerRepository(
          { apiUrl: apiUrl(), installationToken: bearer },
          index,
          remoteUrl,
        );
        await context.globalState.update(REPOSITORY_ID, repository.id);
        await context.globalState.update(WORKSPACE_ID, repository.workspaceId);
        vscode.window.showInformationMessage(
          "Indexed " +
            index.fileCount +
            " files locally and connected " +
            repository.name +
            ".",
        );
      } catch (error) {
        vscode.window.showErrorMessage(
          error instanceof Error
            ? error.message
            : "Could not connect repository.",
        );
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("omi.startMeeting", async () => {
      try {
        const title = await vscode.window.showInputBox({
          title: "Start Omi meeting context",
          prompt: "Meeting title",
          ignoreFocusOut: true,
        });
        if (!title?.trim()) return;
        const meeting = await request<{ id: string }>(
          context,
          "/meetings",
          "POST",
          { title: title.trim() },
        );
        await context.globalState.update(SESSION_ID, meeting.id);
        sequence = 0;
        active = true;
        vscode.window.showInformationMessage(
          "Omi editor context capture is active. Audio and screenshots remain off.",
        );
        const editor = vscode.window.activeTextEditor;
        if (editor) await captureContext(context, editor);
      } catch (error) {
        vscode.window.showErrorMessage(
          error instanceof Error
            ? error.message
            : "Could not start meeting context.",
        );
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("omi.stopMeeting", async () => {
      const sessionId = context.globalState.get<string>(SESSION_ID);
      active = false;
      try {
        if (sessionId)
          await request(
            context,
            "/meetings/" + encodeURIComponent(sessionId) + "/stop",
            "POST",
          );
        await context.globalState.update(SESSION_ID, undefined);
        vscode.window.showInformationMessage(
          "Omi editor context capture stopped.",
        );
      } catch (error) {
        vscode.window.showErrorMessage(
          error instanceof Error
            ? error.message
            : "Could not stop the Omi meeting.",
        );
      }
    }),
  );

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (active && editor)
        pending = pending
          .then(() => captureContext(context, editor))
          .catch((error: unknown) => {
            vscode.window.setStatusBarMessage(
              error instanceof Error
                ? error.message
                : "Omi context event failed",
              5000,
            );
          });
    }),
  );
}

async function captureContext(
  context: vscode.ExtensionContext,
  editor: vscode.TextEditor,
): Promise<void> {
  if (!active) return;
  const repositoryId = context.globalState.get<string>(REPOSITORY_ID);
  const sessionId = context.globalState.get<string>(SESSION_ID);
  const workspaceId = context.globalState.get<string>(WORKSPACE_ID);
  if (!repositoryId || !sessionId || !workspaceId) return;
  const rootPath = currentRepository().uri.fsPath;
  if (editor.document.uri.scheme !== "file") return;
  const pathFromRoot = relative(rootPath, editor.document.uri.fsPath);
  if (
    pathFromRoot === ".." ||
    pathFromRoot.startsWith(".." + sep) ||
    isAbsolute(pathFromRoot)
  )
    return;
  const activeFile = pathFromRoot.split(sep).join("/").slice(0, 2048);
  const event = createIdeContextEvent({
    workspaceId,
    sessionId,
    repositoryId,
    sequence: sequence++,
    activeFile,
    isDirty: editor.document.isDirty,
  });
  // Events contain relative paths only; file contents and selections are never captured.
  await request(context, "/events", "POST", event);
}

export function deactivate(): void {
  active = false;
}
