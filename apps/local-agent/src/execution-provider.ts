import { OllamaProvider, type AgentToolDefinition } from "@omi/ai-providers";
import type {
  OmiAgentProvider,
  OmiAgentResponse,
} from "@omi/execution-harness";

export function createExecutionProvider(options: {
  readonly endpoint?: string;
  readonly modelId: string;
  readonly cpuOnly?: boolean;
  readonly allowRemote?: boolean;
}): OmiAgentProvider {
  const provider = new OllamaProvider({
    endpoint: options.endpoint,
    cpuOnly: options.cpuOnly,
    allowRemote: options.allowRemote,
  });
  return {
    async stream(input): Promise<OmiAgentResponse> {
      const tools: readonly AgentToolDefinition[] = input.tools.map(
        (tool) =>
          ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          }) satisfies AgentToolDefinition,
      );
      const result = await provider.generateAgent({
        modelId: options.modelId,
        system: input.systemPrompt,
        prompt: input.prompt,
        tools,
        contextTokens: 32768,
        temperature: 0.1,
        signal: input.signal,
      });
      return {
        text: result.text,
        toolCalls: result.toolCalls.map((call) => ({
          callId: call.id,
          name: call.name,
          arguments: call.arguments,
        })),
        usage: undefined,
      };
    },
  };
}
