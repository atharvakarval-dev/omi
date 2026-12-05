import { z } from "zod";
import type {
  GenerationRequest,
  GenerationResult,
  InferenceProvider,
  ModelDescriptor,
  ProviderHealth,
} from "./types";
import { assertLocalEndpoint, isLoopbackHost, withTimeout } from "./types";

const OllamaTagsSchema = z.object({
  models: z.array(
    z.object({
      name: z.string(),
      model: z.string().optional(),
      details: z
        .object({
          family: z.string().optional(),
          parameter_size: z.string().optional(),
          quantization_level: z.string().optional(),
        })
        .optional(),
    }),
  ),
});
const OllamaShowSchema = z.object({
  capabilities: z.array(z.string()).optional(),
  model_info: z.record(z.string(), z.unknown()).optional(),
  details: z.object({ family: z.string().optional() }).optional(),
});
const OllamaResponseSchema = z.object({
  response: z.string(),
  prompt_eval_count: z.number().optional(),
  eval_count: z.number().optional(),
  model: z.string().optional(),
});

export interface OllamaProviderOptions {
  readonly endpoint?: string;
  readonly timeoutMs?: number;
  readonly allowRemote?: boolean;
  readonly fetch?: typeof fetch;
}

/** Ollama development adapter. It never downloads models and defaults to loopback-only. */
export class OllamaProvider implements InferenceProvider {
  readonly id = "ollama";
  readonly local: boolean;
  private readonly endpoint: URL;
  private readonly timeoutMs: number;
  private readonly request: typeof fetch;

  constructor(options: OllamaProviderOptions = {}) {
    this.endpoint = assertLocalEndpoint(
      options.endpoint ?? "http://127.0.0.1:11434",
      options.allowRemote,
    );
    this.local = isLoopbackHost(this.endpoint.hostname);
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.request = options.fetch ?? fetch;
  }

  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const checkedAt = new Date().toISOString();
    try {
      const response = await this.request(this.url("/api/version"), {
        signal: withTimeout(signal, 5000),
      });
      return {
        available: response.ok,
        providerId: this.id,
        detail: response.ok
          ? "Ollama is responding."
          : `Ollama returned HTTP ${response.status}.`,
        checkedAt,
      };
    } catch (error) {
      return {
        available: false,
        providerId: this.id,
        detail:
          error instanceof Error ? error.message : "Ollama is unavailable.",
        checkedAt,
      };
    }
  }

  async discoverModels(
    signal?: AbortSignal,
  ): Promise<readonly ModelDescriptor[]> {
    const response = await this.request(this.url("/api/tags"), {
      signal: withTimeout(signal, 8000),
    });
    if (!response.ok)
      throw new Error(`Ollama model discovery failed (${response.status}).`);
    const tags = OllamaTagsSchema.parse(await response.json());
    const descriptors: ModelDescriptor[] = [];
    for (const item of tags.models) {
      let supportsVision = false;
      try {
        const infoResponse = await this.request(this.url("/api/show"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: item.name }),
          signal: withTimeout(signal, 8000),
        });
        if (infoResponse.ok) {
          const info = OllamaShowSchema.parse(await infoResponse.json());
          supportsVision = info.capabilities?.includes("vision") ?? false;
        }
      } catch {
        /* Model listing still succeeds if an older server has no show response. */
      }
      descriptors.push({
        id: item.name,
        providerId: this.id,
        displayName: item.name,
        local: this.local,
        supportsStructuredOutput: true,
        supportsVision,
      });
    }
    return descriptors;
  }

  async generate<T>(
    request: GenerationRequest<T>,
  ): Promise<GenerationResult<T>> {
    const started = Date.now();
    const response = await this.request(this.url("/api/generate"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: request.modelId,
        system: request.system,
        prompt: request.prompt,
        stream: false,
        format: z.toJSONSchema(request.schema),
        options: {
          num_ctx: request.contextTokens,
          num_predict: request.maxOutputTokens,
          num_thread: request.cpuThreads,
          temperature: request.temperature ?? 0.1,
        },
        keep_alive: "5m",
      }),
      signal: withTimeout(request.signal, this.timeoutMs),
    });
    if (!response.ok)
      throw new Error(`Ollama generation failed (${response.status}).`);
    const output = OllamaResponseSchema.parse(await response.json());
    let raw: unknown;
    try {
      raw = JSON.parse(output.response);
    } catch {
      throw new Error(
        "Ollama returned invalid JSON for a structured response.",
      );
    }
    const value = request.schema.parse(raw);
    return {
      value,
      providerId: this.id,
      modelId: output.model ?? request.modelId,
      durationMs: Date.now() - started,
      inputTokens: output.prompt_eval_count,
      outputTokens: output.eval_count,
      local: this.local,
    };
  }

  async unload(modelId?: string, signal?: AbortSignal): Promise<void> {
    if (!modelId) return;
    const response = await this.request(this.url("/api/generate"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: modelId, keep_alive: 0 }),
      signal: withTimeout(signal, 10_000),
    });
    if (!response.ok)
      throw new Error(`Ollama model unload failed (${response.status}).`);
  }

  private url(path: string): URL {
    return new URL(this.endpoint.toString().replace(/\/$/, "") + path);
  }
}
