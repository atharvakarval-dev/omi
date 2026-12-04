import { ReadinessSchema, type Readiness } from "@omi/contracts";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "/api/v1";
const TOKEN_KEY = "omi.installationToken";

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
  const data: unknown = await response.json();
  return ReadinessSchema.parse(data);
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
