import { z } from "zod";
import type {
  GenerationRequest,
  GenerationResult,
  InferenceProvider,
  ModelDescriptor,
  ProviderHealth,
} from "./types";
import { assertLocalEndpoint, isLoopbackHost, withTimeout } from "./types";

const ModelsSchema = z.object({ data: z.array(z.object({ id: z.string() })) });
const CompletionSchema = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string() }) }))
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
    })
    .optional(),
});

export interface LlamaCppProviderOptions {
  readonly endpoint?: string;
  readonly modelId?: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
  readonly allowRemote?: boolean;
  readonly fetch?: typeof fetch;
}

/** Adapter for llama.cpp's local OpenAI-compatible server; model binaries are managed externally. */
export class LlamaCppProvider implements InferenceProvider {
  readonly id = "llama-cpp";
  readonly local: boolean;
  private readonly base: URL;
  private readonly modelId: string;
  private readonly timeoutMs: number;
  private readonly request: typeof fetch;
  private readonly apiKey?: string;

  constructor(options: LlamaCppProviderOptions = {}) {
    this.base = assertLocalEndpoint(
      options.endpoint ?? "http://127.0.0.1:8080",
      options.allowRemote,
    );
    this.local = isLoopbackHost(this.base.hostname);
    this.modelId = options.modelId ?? "local-model";
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.request = options.fetch ?? fetch;
    this.apiKey = options.apiKey;
  }

  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const checkedAt = new Date().toISOString();
    try {
      const response = await this.request(this.url("/health"), {
        signal: withTimeout(signal, 5000),
      });
      return {
        available: response.ok,
        providerId: this.id,
        detail: response.ok
          ? "llama.cpp server is responding."
          : `llama.cpp returned HTTP ${response.status}.`,
        checkedAt,
      };
    } catch (error) {
      return {
        available: false,
        providerId: this.id,
        detail:
          error instanceof Error ? error.message : "llama.cpp is unavailable.",
        checkedAt,
      };
    }
  }

  async discoverModels(
    signal?: AbortSignal,
  ): Promise<readonly ModelDescriptor[]> {
    const response = await this.request(this.url("/v1/models"), {
      headers: this.headers(),
      signal: withTimeout(signal, 8000),
    });
    if (!response.ok)
      throw new Error(`llama.cpp model discovery failed (${response.status}).`);
    const models = ModelsSchema.parse(await response.json()).data;
    return models.map((model) => ({
      id: model.id,
      providerId: this.id,
      displayName: model.id,
      local: this.local,
      supportsStructuredOutput: true,
      supportsVision: false,
    }));
  }

  async generate<T>(
    request: GenerationRequest<T>,
  ): Promise<GenerationResult<T>> {
    const started = Date.now();
    const response = await this.request(this.url("/v1/chat/completions"), {
      method: "POST",
      headers: { ...this.headers(), "Content-Type": "application/json" },
      body: JSON.stringify({
        model: request.modelId || this.modelId,
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.prompt },
        ],
        stream: false,
        max_tokens: request.maxOutputTokens,
        n_threads: request.cpuThreads,
        temperature: request.temperature ?? 0.1,
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "omi_response",
            strict: true,
            schema: z.toJSONSchema(request.schema),
          },
        },
      }),
      signal: withTimeout(request.signal, this.timeoutMs),
    });
    if (!response.ok)
      throw new Error(`llama.cpp generation failed (${response.status}).`);
    const result = CompletionSchema.parse(await response.json());
    let raw: unknown;
    try {
      raw = JSON.parse(result.choices[0].message.content);
    } catch {
      throw new Error(
        "llama.cpp returned invalid JSON for a structured response.",
      );
    }
    return {
      value: request.schema.parse(raw),
      providerId: this.id,
      modelId: request.modelId || this.modelId,
      durationMs: Date.now() - started,
      inputTokens: result.usage?.prompt_tokens,
      outputTokens: result.usage?.completion_tokens,
      local: this.local,
    };
  }

  async unload(_modelId?: string, _signal?: AbortSignal): Promise<void> {
    /* Server lifecycle belongs to the user-managed llama.cpp process. */
  }
  private headers(): HeadersInit {
    return this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {};
  }
  private url(path: string): URL {
    const prefix = this.base.pathname.replace(/\/$/, "");
    return new URL(prefix + path, this.base.origin);
  }
}
