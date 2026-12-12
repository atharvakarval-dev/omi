export type HarnessStatus =
  | "requirement_identified"
  | "plan_generated"
  | "approval_requested"
  | "awaiting_approval"
  | "approved"
  | "waiting_for_device"
  | "preparing_environment"
  | "analysing_repository"
  | "implementing"
  | "running_verification"
  | "repairing"
  | "validating_diff"
  | "awaiting_final_review"
  | "completed"
  | "failed"
  | "cancelled";

export interface HarnessExecutionRequest {
  readonly schemaVersion: "1.0";
  readonly executionId: string;
  readonly requirementId: string;
  readonly planRevision: number;
  readonly repositoryIds: readonly string[];
  readonly snapshotIds: Readonly<Record<string, string>>;
  readonly targetDeviceId: string;
  readonly requirement: string;
  readonly meetingContextIds: readonly string[];
  readonly screenshotArtifactIds: readonly string[];
  readonly approvedCommands: readonly string[];
  readonly deniedCommands: readonly string[];
  readonly networkPolicy: "none" | "approved";
  readonly budget: {
    readonly maxTurns: number;
    readonly maxToolCalls: number;
    readonly maxVerificationRetries: number;
  };
}

export interface HarnessToolCall {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface HarnessToolResult {
  readonly callId: string;
  readonly name: string;
  readonly ok: boolean;
  readonly output: unknown;
  readonly durationMs: number;
}

export interface HarnessEvent {
  readonly schemaVersion: "1.0";
  readonly executionId: string;
  readonly sequence: number;
  readonly type:
    | "status"
    | "progress"
    | "tool_start"
    | "tool_end"
    | "permission_request"
    | "patch"
    | "verification"
    | "error";
  readonly status?: HarnessStatus;
  readonly message?: string;
  readonly toolCall?: HarnessToolCall;
  readonly toolResult?: HarnessToolResult;
  readonly patch?: string;
  readonly at: string;
}

export interface HarnessTool {
  readonly name: string;
  execute(
    call: HarnessToolCall,
    signal?: AbortSignal,
  ): Promise<HarnessToolResult>;
}

export interface HarnessEventSink {
  emit(event: HarnessEvent): Promise<void> | void;
}

export interface OmiAgentToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface OmiAgentResponse {
  readonly text: string;
  readonly toolCalls: readonly HarnessToolCall[];
  readonly usage?: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
  };
}

export interface OmiAgentProvider {
  stream(input: {
    readonly systemPrompt: string;
    readonly prompt: string;
    readonly tools: readonly OmiAgentToolDefinition[];
    readonly history: readonly {
      readonly response: OmiAgentResponse;
      readonly results: readonly HarnessToolResult[];
    }[];
    readonly signal?: AbortSignal;
  }): Promise<OmiAgentResponse>;
}
