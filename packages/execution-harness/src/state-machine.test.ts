import { describe, expect, it } from "vitest";
import { OmiExecutionStateMachine } from "./state-machine";
import { OmiExecutionPolicy } from "./policy";
import type { HarnessExecutionRequest, HarnessTool } from "./types";
import { OmiAgentCore } from "./core";
import { exportVerifiedTrainingJsonl } from "./training";

const request: HarnessExecutionRequest = {
  schemaVersion: "1.0",
  executionId: "00000000-0000-4000-8000-000000000001",
  requirementId: "00000000-0000-4000-8000-000000000002",
  planRevision: 1,
  repositoryIds: ["00000000-0000-4000-8000-000000000003"],
  snapshotIds: {
    "00000000-0000-4000-8000-000000000003":
      "00000000-0000-4000-8000-000000000004",
  },
  targetDeviceId: "00000000-0000-4000-8000-000000000005",
  requirement: "Add filtering.",
  meetingContextIds: [],
  screenshotArtifactIds: [],
  approvedCommands: ["pnpm test"],
  deniedCommands: ["rm -rf", "git push", "npm publish"],
  networkPolicy: "none",
  budget: { maxTurns: 20, maxToolCalls: 50, maxVerificationRetries: 3 },
};

describe("Omi execution state machine", () => {
  it("emits state transitions and bounded tool events", async () => {
    const events: unknown[] = [];
    const state = new OmiExecutionStateMachine(request, {
      emit: (event) => {
        events.push(event);
      },
    });
    await state.transition("plan_generated");
    await state.transition("approval_requested");
    await state.transition("awaiting_approval");
    await state.transition("approved");
    expect(state.getStatus()).toBe("approved");
    expect(events).toHaveLength(4);
  });

  it("rejects denied commands and traversal paths", () => {
    const policy = new OmiExecutionPolicy(request);
    expect(
      policy.validateToolCall({
        callId: "1",
        name: "omi_execute_command",
        arguments: { command: "git push" },
      }).allowed,
    ).toBe(false);
    expect(
      policy.validateToolCall({
        callId: "2",
        name: "omi_read_authorized_file",
        arguments: { path: "../secret.txt" },
      }).allowed,
    ).toBe(false);
  });

  it("intercepts tool calls before execution", async () => {
    let executed = false;
    const tool: HarnessTool = {
      name: "omi_execute_command",
      execute: async () => {
        executed = true;
        return {
          callId: "1",
          name: "omi_execute_command",
          ok: true,
          output: "ok",
          durationMs: 0,
        };
      },
    };
    const state = new OmiExecutionStateMachine(request, { emit: () => {} });
    await expect(
      state.executeTool(tool, {
        callId: "1",
        name: "omi_execute_command",
        arguments: { command: "git push" },
      }),
    ).rejects.toThrow("denied");
    expect(executed).toBe(false);
  });

  it("denies writes and commands even when a command is listed in the plan", () => {
    const policy = new OmiExecutionPolicy(request);
    for (const name of [
      "omi_run_checks",
      "omi_execute_command",
      "omi_apply_workspace_patch",
    ]) {
      expect(
        policy.validateToolCall({
          callId: "1",
          name,
          arguments: { command: "pnpm test" },
        }).allowed,
      ).toBe(false);
    }
  });

  it("preserves the original requirement and returns tool results to the model", async () => {
    const name = "omi_read_authorized_file";
    const repositoryId = request.repositoryIds[0]!;
    const call = {
      callId: "1",
      name,
      arguments: {
        repositoryId,
        snapshotId: request.snapshotIds[repositoryId],
        path: "src/page.ts",
      },
    };
    const core = new OmiAgentCore({
      request,
      systemPrompt: "Review the approved scope.",
      sink: { emit: () => {} },
      tools: [
        {
          name,
          execute: async () => ({
            callId: "1",
            name,
            ok: true,
            output: "fixture",
            durationMs: 0,
          }),
        },
      ],
      provider: {
        stream: async ({ prompt, history }) => {
          expect(prompt).toBe("Add filtering");
          if (!history.length) return { text: "", toolCalls: [call] };
          expect(history[0]?.response.toolCalls).toEqual([call]);
          expect(history[0]?.results[0]?.output).toBe("fixture");
          return { text: "Proposed change", toolCalls: [] };
        },
      },
    });
    await expect(core.run("Add filtering")).resolves.toBe("Proposed change");
    expect(core.getStatus()).toBe("awaiting_final_review");
  });

  it("runs the Omi-owned agent core with cancellation support", async () => {
    const core = new OmiAgentCore({
      request,
      sink: { emit: () => {} },
      systemPrompt: "Implement within the approved repository scope.",
      provider: {
        stream: async () => ({
          text: "Implementation complete.",
          toolCalls: [],
        }),
      },
      tools: [],
    });
    await expect(core.run("Add filtering")).resolves.toBe(
      "Implementation complete.",
    );
    await core.cancel();
    expect(core.getStatus()).toBe("cancelled");
  });

  it("exports only verified non-error traces as training JSONL", () => {
    const jsonl = exportVerifiedTrainingJsonl([
      {
        executionId: "omi-1",
        requirementId: "req-1",
        planRevision: 1,
        prompt: "Add filtering",
        response: "Added filtering.",
        repositoryIds: ["repo-1"],
        evidenceIds: ["evidence-1"],
        toolEvents: [],
      },
      {
        executionId: "omi-2",
        requirementId: "req-2",
        planRevision: 1,
        prompt: "Add export",
        response: "Failed.",
        repositoryIds: ["repo-1"],
        evidenceIds: [],
        toolEvents: [
          {
            schemaVersion: "1.0",
            executionId: "omi-2",
            sequence: 1,
            type: "error",
            at: new Date().toISOString(),
          },
        ],
      },
    ]);
    expect(jsonl.trim().split("\n")).toHaveLength(1);
    expect(jsonl).toContain("omi-1");
    expect(jsonl).not.toContain("omi-2");
  });
});
