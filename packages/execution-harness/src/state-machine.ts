import type {
  HarnessExecutionRequest,
  HarnessEvent,
  HarnessEventSink,
  HarnessStatus,
  HarnessTool,
  HarnessToolCall,
  HarnessToolResult,
} from "./types";
import { OmiExecutionPolicy } from "./policy";

const transitions = new Map<HarnessStatus, readonly HarnessStatus[]>([
  ["requirement_identified", ["plan_generated", "cancelled"]],
  ["plan_generated", ["approval_requested", "cancelled"]],
  ["approval_requested", ["awaiting_approval", "cancelled"]],
  ["awaiting_approval", ["approved", "cancelled"]],
  ["approved", ["waiting_for_device", "cancelled"]],
  ["waiting_for_device", ["preparing_environment", "cancelled"]],
  ["preparing_environment", ["analysing_repository", "failed", "cancelled"]],
  [
    "analysing_repository",
    ["implementing", "awaiting_final_review", "failed", "cancelled"],
  ],
  [
    "implementing",
    ["running_verification", "awaiting_final_review", "failed", "cancelled"],
  ],
  [
    "running_verification",
    ["repairing", "validating_diff", "failed", "cancelled"],
  ],
  [
    "repairing",
    ["running_verification", "awaiting_final_review", "failed", "cancelled"],
  ],
  ["validating_diff", ["awaiting_final_review", "failed", "cancelled"]],
  ["awaiting_final_review", ["completed", "cancelled"]],
  ["completed", []],
  ["failed", ["waiting_for_device", "cancelled"]],
  ["cancelled", []],
]);

export class OmiExecutionStateMachine {
  private status: HarnessStatus;
  private sequence = 0;
  private toolCalls = 0;
  private readonly policy: OmiExecutionPolicy;

  constructor(
    private readonly request: HarnessExecutionRequest,
    private readonly sink: HarnessEventSink,
    initialStatus: HarnessStatus = "requirement_identified",
  ) {
    this.status = initialStatus;
    this.policy = new OmiExecutionPolicy(request);
  }

  getStatus(): HarnessStatus {
    return this.status;
  }

  async transition(status: HarnessStatus): Promise<void> {
    const allowed = transitions.get(this.status)?.includes(status);
    if (!allowed)
      throw new Error(
        `Invalid execution transition ${this.status} -> ${status}.`,
      );
    this.status = status;
    await this.emit({
      type: "status",
      status,
      message: status,
    });
  }

  async executeTool(
    tool: HarnessTool,
    call: HarnessToolCall,
    signal?: AbortSignal,
  ): Promise<HarnessToolResult> {
    signal?.throwIfAborted();
    if (this.toolCalls >= this.request.budget.maxToolCalls)
      throw new Error("Execution tool-call budget exhausted.");
    const decision = this.policy.validateToolCall(call);
    if (!decision.allowed) {
      await this.emit({
        type: "permission_request",
        message: decision.reason,
        toolCall: call,
      });
      throw new Error(decision.reason);
    }
    this.toolCalls++;
    await this.emit({ type: "tool_start", toolCall: call });
    const started = Date.now();
    try {
      const result = await tool.execute(call, signal);
      const completed = {
        ...result,
        callId: call.callId,
        name: call.name,
        durationMs: Date.now() - started,
      };
      await this.emit({
        type: "tool_end",
        toolCall: call,
        toolResult: completed,
      });
      return completed;
    } catch (error) {
      await this.emit({
        type: "error",
        message:
          error instanceof Error ? error.message : "Tool execution failed.",
        toolCall: call,
      });
      throw error;
    }
  }

  cancel(): Promise<void> {
    return this.transition("cancelled");
  }

  async emit(
    event: Omit<
      HarnessEvent,
      "schemaVersion" | "executionId" | "sequence" | "at"
    >,
  ): Promise<void> {
    await this.sink.emit({
      schemaVersion: "1.0",
      executionId: this.request.executionId,
      sequence: ++this.sequence,
      at: new Date().toISOString(),
      ...event,
    });
  }
}
