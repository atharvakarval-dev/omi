import type { z } from "zod";

export interface ModelDescriptor {
  readonly id: string;
  readonly providerId: string;
  readonly displayName: string;
  readonly local: boolean;
  readonly supportsStructuredOutput: boolean;
  readonly supportsVision: boolean;
  readonly contextTokens?: number;
}
export interface ProviderHealth {
  readonly available: boolean;
  readonly providerId: string;
  readonly detail?: string;
  readonly checkedAt: string;
}
export interface GenerationRequest<T> {
  readonly modelId: string;
  readonly system: string;
  readonly prompt: string;
  readonly schema: z.ZodType<T>;
  readonly maxOutputTokens: number;
  readonly contextTokens: number;
  readonly cpuThreads?: number;
  readonly temperature?: number;
  readonly signal?: AbortSignal;
}
export interface GenerationResult<T> {
  readonly value: T;
  readonly providerId: string;
  readonly modelId: string;
  readonly durationMs: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly firstTokenMs?: number;
  readonly tokensPerSecond?: number;
  readonly local: boolean;
}
export interface InferenceProvider {
  readonly id: string;
  readonly local: boolean;
  health(signal?: AbortSignal): Promise<ProviderHealth>;
  discoverModels(signal?: AbortSignal): Promise<readonly ModelDescriptor[]>;
  generate<T>(request: GenerationRequest<T>): Promise<GenerationResult<T>>;
  unload(modelId?: string, signal?: AbortSignal): Promise<void>;
}

export interface AgentToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}
export interface AgentToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}
export interface AgentGenerationRequest {
  readonly history?: readonly (
    | {
        role: "assistant";
        content: string;
        tool_calls: {
          function: {
            name: string;
            arguments: Readonly<Record<string, unknown>>;
          };
        }[];
      }
    | { role: "tool"; tool_name: string; content: string }
  )[];
  readonly maxOutputTokens?: number;
  readonly modelId: string;
  readonly system: string;
  readonly prompt: string;
  readonly tools: readonly AgentToolDefinition[];
  readonly contextTokens: number;
  readonly temperature?: number;
  readonly signal?: AbortSignal;
}
export interface AgentGenerationResult {
  readonly text: string;
  readonly toolCalls: readonly AgentToolCall[];
  readonly modelId: string;
  readonly local: boolean;
  readonly durationMs: number;
}

export function isLoopbackHost(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(
    hostname.toLowerCase(),
  );
}

export function assertLocalEndpoint(
  endpoint: string,
  allowRemote = false,
): URL {
  const url = new URL(endpoint);
  const localHost = isLoopbackHost(url.hostname);
  if (
    !allowRemote &&
    (!localHost || (url.protocol !== "http:" && url.protocol !== "https:"))
  ) {
    throw new Error(
      "Remote inference is disabled. Configure a loopback model endpoint or explicitly authorize a remote provider.",
    );
  }
  if (allowRemote && url.protocol !== "https:" && !localHost)
    throw new Error("Remote inference endpoints must use HTTPS.");
  url.pathname = url.pathname.replace(/\/$/, "");
  return url;
}

export function withTimeout(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timer = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timer]) : timer;
}
