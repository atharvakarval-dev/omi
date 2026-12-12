import type {
  HarnessEventSink,
  HarnessExecutionRequest,
  HarnessTool,
  HarnessToolResult,
  OmiAgentResponse,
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
  private readonly controller = new AbortController();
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
    this.controller.abort();
  }

  async run(prompt: string, signal?: AbortSignal): Promise<string> {
    const runSignal = signal
      ? AbortSignal.any([signal, this.controller.signal])
      : this.controller.signal;
    runSignal.throwIfAborted();
    await this.state.transition("waiting_for_device");
    const history: {
      response: OmiAgentResponse;
      results: HarnessToolResult[];
    }[] = [];
    try {
      runSignal.throwIfAborted();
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

      for (let turn = 0; turn < this.options.request.budget.maxTurns; turn++) {
        runSignal.throwIfAborted();
        const response = await this.options.provider.stream({
          systemPrompt: this.options.systemPrompt,
          prompt,
          tools: toolDefinitions,
          history: [...history],
          signal: runSignal,
        });
        runSignal.throwIfAborted();
        if (response.toolCalls.length === 0) {
          await this.state.transition("awaiting_final_review");
          return response.text;
        }
        const results: HarnessToolResult[] = [];
        for (const call of response.toolCalls) {
          runSignal.throwIfAborted();
          const tool = toolByName.get(call.name);
          if (!tool) throw new Error(`Tool ${call.name} is unavailable.`);
          results.push(await this.state.executeTool(tool, call, runSignal));
        }
        history.push({ response, results });
      }
      throw new Error("Execution turn budget exhausted.");
    } catch (error) {
      if (this.state.getStatus() === "cancelled") throw error;
      if (runSignal.aborted) {
        await this.state.cancel();
      } else {
        await this.state.emit({
          type: "error",
          message: error instanceof Error ? error.message : "Execution failed.",
        });
        await this.state.transition("failed");
      }
      throw error;
    }
  }
}
