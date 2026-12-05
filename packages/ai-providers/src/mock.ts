import type {
  GenerationRequest,
  GenerationResult,
  InferenceProvider,
  ModelDescriptor,
  ProviderHealth,
} from "./types";

export type MockResponseFactory = (
  request: GenerationRequest<unknown>,
) => unknown | Promise<unknown>;
export class MockProvider implements InferenceProvider {
  readonly id = "mock";
  readonly local = true;
  readonly calls: GenerationRequest<unknown>[] = [];
  constructor(
    private readonly factory: MockResponseFactory = (request) =>
      request.schema.parse({}),
    private readonly models: readonly ModelDescriptor[] = [
      {
        id: "mock-v1",
        providerId: "mock",
        displayName: "Mock provider",
        local: true,
        supportsStructuredOutput: true,
        supportsVision: false,
        contextTokens: 8192,
      },
    ],
  ) {}
  async health(): Promise<ProviderHealth> {
    return {
      available: true,
      providerId: this.id,
      detail: "Deterministic test provider.",
      checkedAt: new Date().toISOString(),
    };
  }
  async discoverModels(): Promise<readonly ModelDescriptor[]> {
    return this.models;
  }
  async generate<T>(
    request: GenerationRequest<T>,
  ): Promise<GenerationResult<T>> {
    const started = Date.now();
    this.calls.push(request as GenerationRequest<unknown>);
    if (request.signal?.aborted)
      throw request.signal.reason ?? new Error("Inference cancelled.");
    const value = request.schema.parse(
      await this.factory(request as GenerationRequest<unknown>),
    );
    return {
      value,
      providerId: this.id,
      modelId: request.modelId || "mock-v1",
      durationMs: Date.now() - started,
      local: true,
    };
  }
  async unload(): Promise<void> {}
}
