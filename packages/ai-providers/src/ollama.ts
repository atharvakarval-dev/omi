import { z } from "zod";
import type {
  GenerationRequest,
  GenerationResult,
  InferenceProvider,
  ModelDescriptor,
  ProviderHealth,
  AgentGenerationRequest,
  AgentGenerationResult,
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
const OllamaResponseChunkSchema = OllamaResponseSchema.extend({
  done: z.boolean().optional(),
  eval_duration: z.number().optional(),
});

const OllamaChatResponseSchema = z.object({
  model: z.string().optional(),
  message: z
    .object({
      content: z.string().optional(),
      tool_calls: z
        .array(
          z.object({
            function: z.object({
              name: z.string(),
              arguments: z.union([
                z.string(),
                z.record(z.string(), z.unknown()),
              ]),
            }),
          }),
        )
        .optional(),
    })
    .optional(),
});

export interface OllamaProviderOptions {
  readonly endpoint?: string;
  readonly timeoutMs?: number;
  readonly allowRemote?: boolean;
  readonly cpuOnly?: boolean;
  readonly fetch?: typeof fetch;
}

/** Ollama development adapter. It never downloads models and defaults to loopback-only. */
export class OllamaProvider implements InferenceProvider {
  readonly id = "ollama";
  readonly local: boolean;
  private readonly endpoint: URL;
  private readonly timeoutMs: number;
  private readonly request: typeof fetch;
  private readonly cpuOnly: boolean;

  constructor(options: OllamaProviderOptions = {}) {
    this.endpoint = assertLocalEndpoint(
      options.endpoint ?? "http://127.0.0.1:11434",
      options.allowRemote,
    );
    this.local = isLoopbackHost(this.endpoint.hostname);
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.request = options.fetch ?? fetch;
    this.cpuOnly = options.cpuOnly ?? false;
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
        stream: true,
        format: z.toJSONSchema(request.schema),
        options: {
          num_ctx: request.contextTokens,
          num_predict: request.maxOutputTokens,
          num_thread: request.cpuThreads,
          ...(this.cpuOnly ? { num_gpu: 0 } : {}),
          temperature: request.temperature ?? 0.1,
        },
        keep_alive: "5m",
      }),
      signal: withTimeout(request.signal, this.timeoutMs),
    });
    if (!response.ok)
      throw new Error(`Ollama generation failed (${response.status}).`);
    if (!response.body)
      throw new Error("Ollama returned an empty response stream.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let responseText = "";
    let output: z.infer<typeof OllamaResponseChunkSchema> | undefined;
    let firstTokenMs: number | undefined;
    while (true) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const part = OllamaResponseChunkSchema.parse(JSON.parse(line));
        if (part.response) {
          firstTokenMs ??= Date.now() - started;
          responseText += part.response;
        }
        if (part.done) output = part;
      }
      if (chunk.done) break;
    }
    if (buffer.trim()) {
      const part = OllamaResponseChunkSchema.parse(JSON.parse(buffer));
      if (part.response) {
        firstTokenMs ??= Date.now() - started;
        responseText += part.response;
      }
      if (part.done) output = part;
    }
    if (!output)
      throw new Error(
        "Ollama ended the stream without a final statistics event.",
      );
    let raw: unknown;
    try {
      raw = JSON.parse(responseText);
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
      firstTokenMs,
      tokensPerSecond:
        output.eval_duration && output.eval_count !== undefined
          ? output.eval_count / (output.eval_duration / 1_000_000_000)
          : undefined,
      local: this.local,
    };
  }

  async generateAgent(
    request: AgentGenerationRequest,
  ): Promise<AgentGenerationResult> {
    const started = Date.now();
    const response = await this.request(this.url("/api/chat"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: request.modelId,
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.prompt },
          ...(request.history ?? []),
        ],
        tools: request.tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
          },
        })),
        stream: false,
        options: {
          ...(request.maxOutputTokens
            ? { num_predict: request.maxOutputTokens }
            : {}),
          num_ctx: request.contextTokens,
          temperature: request.temperature ?? 0.1,
          ...(this.cpuOnly ? { num_gpu: 0 } : {}),
        },
      }),
      signal: withTimeout(request.signal, this.timeoutMs),
      redirect: "error",
    });
    if (!response.ok)
      throw new Error(`Ollama agent generation failed (${response.status}).`);
    const result = OllamaChatResponseSchema.parse(await response.json());
    const toolCalls = (result.message?.tool_calls ?? []).map((call, index) => {
      const argumentsValue =
        typeof call.function.arguments === "string"
          ? JSON.parse(call.function.arguments)
          : call.function.arguments;
      return {
        id: `${request.modelId}-${index + 1}-${Date.now()}`,
        name: call.function.name,
        arguments:
          argumentsValue && typeof argumentsValue === "object"
            ? argumentsValue
            : {},
      };
    });
    return {
      text: result.message?.content ?? "",
      toolCalls,
      modelId: result.model ?? request.modelId,
      local: this.local,
      durationMs: Date.now() - started,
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
