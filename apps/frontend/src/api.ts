import {
  EngineeringNotesPageSchema,
  IntelligenceJobSchema,
  AssistantJobSchema,
  ImplementationApprovalPreviewSchema,
  ImplementationExecutionSchema,
  ImplementationExecutionPageSchema,
  type ImplementationApprovalPreviewRequest,
  AssistantPatchPreviewSchema,
  type PatchReviewPlan,
  type AssistantRequest,
  ReadinessSchema,
  type ExplorerDirectory,
  type ExplorerSearch,
  type ExplorerDiff,
  ExplorerContentSchema,
  type DiscussionAnalysisRequest,
  type IntelligenceJob,
  type Readiness,
} from "@omi/contracts";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "/api/v1";
const TOKEN_KEY = "omi.installationToken";
const LOCAL_AGENT_TOKEN_KEY = "omi.localAgentToken";
const LOCAL_AGENT_URL_KEY = "omi.localAgentUrl";

export interface Meeting {
  id: string;
  title: string;
  status: "capturing" | "processing" | "ready" | "failed" | "stopped";
  startedAt: string;
  endedAt?: string | null;
}
export interface Repository {
  id: string;
  name: string;
  remoteUrl?: string | null;
  defaultBranch?: string | null;
  createdAt: string;
}
export interface LocalRepository {
  repositoryId: string;
  name: string;
  frameworks: readonly string[];
  rootPath: string;
  snapshotId?: string;
  indexedAt?: string;
  stats?: {
    fileCount: number;
    symbolCount: number;
    dependencyCount: number;
    endpointCount: number;
    apiCallCount: number;
    excludedFileCount?: number;
  };
}
export interface LocalAgentModels {
  provider: { available: boolean; detail?: string; providerId: string };
  models: readonly { id: string; displayName: string; local: boolean }[];
  hardware: {
    architecture: string;
    logicalCores: number;
    totalMemoryBytes: number;
    availableMemoryBytes: number;
    gpus: readonly unknown[];
  };
}

export function getLocalAgentToken(): string {
  return sessionStorage.getItem(LOCAL_AGENT_TOKEN_KEY) ?? "";
}
export function saveLocalAgentToken(value: string): void {
  if (value.trim()) sessionStorage.setItem(LOCAL_AGENT_TOKEN_KEY, value.trim());
  else sessionStorage.removeItem(LOCAL_AGENT_TOKEN_KEY);
}
export function getLocalAgentUrl(): string {
  return sessionStorage.getItem(LOCAL_AGENT_URL_KEY) ?? "http://127.0.0.1:4711";
}
export function saveLocalAgentUrl(value: string): void {
  sessionStorage.setItem(LOCAL_AGENT_URL_KEY, value.trim().replace(/\/$/, ""));
}

async function localAgentRequest<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const token = getLocalAgentToken();
  if (!token)
    throw new Error(
      "Enter the local-agent token printed when you start omi-agent serve.",
    );
  const agentUrl = getLocalAgentUrl();
  const base = new URL(agentUrl);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname.toLowerCase())
  )
    throw new Error(
      "The local agent URL must use HTTP or HTTPS and point to this computer.",
    );
  let response: Response;
  try {
    response = await fetch(agentUrl + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error(
      "Could not connect to the local Omi agent. Start it with omi-agent serve and confirm its local URL.",
    );
  }
  const data: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message =
      typeof data === "object" &&
      data !== null &&
      "error" in data &&
      typeof data.error === "string"
        ? data.error
        : `Local-agent request failed (${response.status}).`;
    throw new Error(message);
  }
  return data as T;
}

export async function getLocalAgentModels(): Promise<LocalAgentModels> {
  if (window.omiDesktop) return window.omiDesktop.getLocalAgentModels();
  return localAgentRequest("/api/v1/intelligence/models");
}
export async function getLocalRepositories(): Promise<LocalRepository[]> {
  if (window.omiDesktop) return window.omiDesktop.getLocalRepositories();
  return (
    await localAgentRequest<{ repositories: LocalRepository[] }>(
      "/api/v1/repositories",
    )
  ).repositories;
}
export async function getExplorerDirectory(
  repositoryId: string,
  path = "",
  offset = 0,
): Promise<ExplorerDirectory> {
  const body = { schemaVersion: "1.0", repositoryId, path, offset } as const;
  if (window.omiDesktop) return window.omiDesktop.getExplorerDirectory(body);
  return localAgentRequest(
    `/api/v1/repositories/${encodeURIComponent(repositoryId)}/explorer/directory`,
    "POST",
    body,
  );
}
export async function searchExplorer(
  repositoryId: string,
  query: string,
  kind: "file" | "symbol",
): Promise<ExplorerSearch> {
  const body = { schemaVersion: "1.0", repositoryId, query, kind } as const;
  if (window.omiDesktop) return window.omiDesktop.searchExplorer(body);
  return localAgentRequest(
    `/api/v1/repositories/${encodeURIComponent(repositoryId)}/explorer/search`,
    "POST",
    body,
  );
}
export async function openExplorerFile(
  repositoryId: string,
  path: string,
  line?: number,
): Promise<void> {
  if (window.omiDesktop) {
    await window.omiDesktop.openExplorerFile(repositoryId, path, line);
    return;
  }
  await localAgentRequest(
    `/api/v1/repositories/${encodeURIComponent(repositoryId)}/explorer/file`,
    "POST",
    { schemaVersion: "1.0", repositoryId, path, ...(line ? { line } : {}) },
  );
}
export async function getExplorerContent(repositoryId: string, path: string) {
  const body = { schemaVersion: "1.0" as const, repositoryId, path };
  const result = window.omiDesktop
    ? await window.omiDesktop.getExplorerContent(body)
    : await localAgentRequest(
        `/api/v1/repositories/${encodeURIComponent(repositoryId)}/explorer/content`,
        "POST",
        body,
      );
  return ExplorerContentSchema.parse(result);
}

export async function getExplorerDiff(
  repositoryId: string,
  path: string,
): Promise<ExplorerDiff> {
  const body = { schemaVersion: "1.0", repositoryId, path } as const;
  if (window.omiDesktop) return window.omiDesktop.getExplorerDiff(body);
  return localAgentRequest(
    `/api/v1/repositories/${encodeURIComponent(repositoryId)}/explorer/diff`,
    "POST",
    body,
  );
}
export async function submitDiscussionAnalysis(
  input: DiscussionAnalysisRequest,
): Promise<IntelligenceJob> {
  return IntelligenceJobSchema.parse(
    window.omiDesktop
      ? await window.omiDesktop.submitDiscussionAnalysis(input)
      : await localAgentRequest("/api/v1/intelligence/jobs", "POST", input),
  );
}
export async function submitAssistant(input: AssistantRequest) {
  return AssistantJobSchema.parse(
    window.omiDesktop
      ? await window.omiDesktop.submitAssistant(input)
      : await localAgentRequest("/api/v2/intelligence/jobs", "POST", input),
  );
}
export async function getAssistantJob(id: string) {
  return AssistantJobSchema.parse(
    window.omiDesktop
      ? await window.omiDesktop.getAssistantJob(id)
      : await localAgentRequest(
          "/api/v2/intelligence/jobs/" + encodeURIComponent(id),
        ),
  );
}
export async function cancelAssistantJob(id: string) {
  if (window.omiDesktop) return window.omiDesktop.cancelAssistantJob(id);
  await localAgentRequest(
    "/api/v2/intelligence/jobs/" + encodeURIComponent(id),
    "DELETE",
  );
}
export async function previewAssistantPatch(
  repositoryId: string,
  plan: PatchReviewPlan,
) {
  const input = { schemaVersion: "2.0", repositoryId, plan };
  return AssistantPatchPreviewSchema.parse(
    window.omiDesktop
      ? await window.omiDesktop.previewAssistantPatch(input)
      : await localAgentRequest(
          "/api/v2/intelligence/patch-preview",
          "POST",
          input,
        ),
  );
}
const implementationBase = "/api/v2/implementation-executions/";

export async function previewImplementation(
  input: ImplementationApprovalPreviewRequest,
) {
  return ImplementationApprovalPreviewSchema.parse(
    window.omiDesktop
      ? await window.omiDesktop.previewImplementation(input)
      : await localAgentRequest(implementationBase + "preview", "POST", input),
  );
}
export async function approveImplementation(
  input: ImplementationApprovalPreviewRequest & { digest: string },
) {
  return ImplementationExecutionSchema.parse(
    window.omiDesktop
      ? await window.omiDesktop.approveImplementation(input)
      : await localAgentRequest(implementationBase + "approve", "POST", input),
  );
}
export async function getImplementationByNote(jobId: string, noteId: string) {
  return ImplementationExecutionSchema.nullable().parse(
    window.omiDesktop
      ? await window.omiDesktop.getImplementationByNote(jobId, noteId)
      : await localAgentRequest(
          implementationBase +
            "by-note/" +
            encodeURIComponent(jobId) +
            "/" +
            encodeURIComponent(noteId),
        ),
  );
}
export async function getImplementation(id: string, after: number) {
  return ImplementationExecutionPageSchema.parse(
    window.omiDesktop
      ? await window.omiDesktop.getImplementation(id, after)
      : await localAgentRequest(
          implementationBase + encodeURIComponent(id) + "?after=" + after,
        ),
  );
}
export async function controlImplementation(
  id: string,
  action: "retry" | "cancel",
) {
  return ImplementationExecutionSchema.parse(
    window.omiDesktop
      ? await (action === "retry"
          ? window.omiDesktop.retryImplementation(id)
          : window.omiDesktop.cancelImplementation(id))
      : await localAgentRequest(
          implementationBase + encodeURIComponent(id) + "/" + action,
          "POST",
          {},
        ),
  );
}

export async function getIntelligenceJob(id: string): Promise<IntelligenceJob> {
  return IntelligenceJobSchema.parse(
    window.omiDesktop
      ? await window.omiDesktop.getIntelligenceJob(id)
      : await localAgentRequest(
          "/api/v1/intelligence/jobs/" + encodeURIComponent(id),
        ),
  );
}
export async function listEngineeringNotes(offset: number) {
  const desktop = window.omiDesktop;
  return EngineeringNotesPageSchema.parse(
    desktop
      ? await desktop.listEngineeringNotes(offset)
      : await localAgentRequest(`/api/v1/intelligence/notes?offset=${offset}`),
  );
}
export async function cancelIntelligenceJob(id: string): Promise<void> {
  if (window.omiDesktop) return window.omiDesktop.cancelIntelligenceJob(id);
  await localAgentRequest(
    "/api/v1/intelligence/jobs/" + encodeURIComponent(id),
    "DELETE",
  );
}

export function getInstallationToken(): string {
  return sessionStorage.getItem(TOKEN_KEY) ?? "";
}
export function saveInstallationToken(token: string): void {
  if (token.trim()) sessionStorage.setItem(TOKEN_KEY, token.trim());
  else sessionStorage.removeItem(TOKEN_KEY);
}
export async function getReadiness(): Promise<Readiness> {
  const response = await fetch(API_BASE + "/health/ready", {
    headers: { Accept: "application/json" },
  });
  const data: unknown = await response.json().catch(() => undefined);
  const readiness = ReadinessSchema.safeParse(data);
  if (!readiness.success) {
    throw new Error("The workspace API did not return a health status.");
  }
  return readiness.data;
}
async function apiRequest<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const token = getInstallationToken();
  if (!token)
    throw new Error("Connect your Omi installation to load workspace data.");
  const response = await fetch(API_BASE + path, {
    method,
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message =
      typeof data === "object" &&
      data !== null &&
      "message" in data &&
      typeof data.message === "string"
        ? data.message
        : "Omi API request failed (" + response.status + ").";
    throw new Error(message);
  }
  return data as T;
}
export async function listMeetings(): Promise<Meeting[]> {
  return (await apiRequest<{ meetings: Meeting[] }>("/meetings")).meetings;
}
export async function listRepositories(): Promise<Repository[]> {
  return (await apiRequest<{ repositories: Repository[] }>("/repositories"))
    .repositories;
}
export function createMeeting(title: string): Promise<Meeting> {
  return apiRequest("/meetings", "POST", { title });
}
export function stopMeeting(id: string): Promise<Meeting> {
  return apiRequest("/meetings/" + encodeURIComponent(id) + "/stop", "POST");
}
