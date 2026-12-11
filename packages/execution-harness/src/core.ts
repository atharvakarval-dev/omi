import type {
  HarnessEventSink,
  HarnessExecutionRequest,
  HarnessTool,
  HarnessToolCall,
  OmiAgentProvider,
  OmiAgentToolDefinition,
} from "./types";
import { OmiExecutionStateMachine } from "./state-machine";

export interface OmiAgentCoreOptions {
  readonly request: HarnessExecutionRequest;
  readonly provider: OmiAgentProvider;
  readonly tools: readonly HarnessTool[];
  readonly sink: HarnessEventSink;
  readonly systemPrompt: string;
}

export class OmiAgentCore {
  private readonly state: OmiExecutionStateMachine;

  constructor(private readonly options: OmiAgentCoreOptions) {
    this.state = new OmiExecutionStateMachine(
      options.request,
      options.sink,
      "approved",
    );
  }

  getStatus() {
    return this.state.getStatus();
  }

  async cancel(): Promise<void> {
    await this.state.cancel();
  }

  async run(prompt: string, signal?: AbortSignal): Promise<string> {
    await this.state.transition("waiting_for_device");
    await this.state.transition("preparing_environment");
    await this.state.transition("analysing_repository");
    await this.state.transition("implementing");
    const toolDefinitions: readonly OmiAgentToolDefinition[] =
      this.options.tools.map((tool) => ({
        name: tool.name,
        description: `Omi execution tool: ${tool.name}`,
        inputSchema: { type: "object", additionalProperties: true },
      }));
    const toolByName = new Map(
      this.options.tools.map((tool) => [tool.name, tool]),
    );
    let userPrompt = prompt;
    let finalText = "";

    for (let turn = 0; turn < this.options.request.budget.maxTurns; turn++) {
      if (signal?.aborted)
        throw new DOMException("Execution cancelled", "AbortError");
      const response = await this.options.provider.stream({
        systemPrompt: this.options.systemPrompt,
        prompt: userPrompt,
        tools: toolDefinitions,
        signal,
      });
      finalText = response.text;
      if (response.toolCalls.length === 0) break;

      for (const call of response.toolCalls) {
        if (signal?.aborted)
          throw new DOMException("Execution cancelled", "AbortError");
        const tool = toolByName.get(call.name);
        if (!tool) {
          const unavailable: HarnessToolCall = {
            callId: call.callId,
            name: call.name,
            arguments: call.arguments,
          };
          await this.options.sink.emit({
            schemaVersion: "1.0",
            executionId: this.options.request.executionId,
            sequence: turn + 1,
            type: "error",
            toolCall: unavailable,
            message: `Tool ${call.name} is unavailable.`,
            at: new Date().toISOString(),
          });
          throw new Error(`Tool ${call.name} is unavailable.`);
        }
        await this.state.executeTool(tool, call, signal);
      }
      userPrompt =
        "Continue the implementation. Review tool results and return the final response when complete.";
    }

    await this.state.transition("running_verification");
    await this.state.transition("validating_diff");
    await this.state.transition("awaiting_final_review");
    return finalText;
  }
}
