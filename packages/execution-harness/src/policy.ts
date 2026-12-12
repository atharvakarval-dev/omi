import type { HarnessExecutionRequest, HarnessToolCall } from "./types";

export type PermissionDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

export class OmiExecutionPolicy {
  constructor(private readonly request: HarnessExecutionRequest) {}

  validateToolCall(call: HarnessToolCall): PermissionDecision {
    if (
      call.name === "omi_apply_workspace_patch" ||
      call.name === "omi_run_checks" ||
      call.name === "omi_execute_command"
    ) {
      return {
        allowed: false,
        reason:
          "Direct code changes and commands are denied. Use the exact-plan approval flow for isolated patch review.",
      };
    }
    if (call.name === "omi_read_authorized_file") {
      const { path, repositoryId, snapshotId } = call.arguments;
      if (
        typeof repositoryId !== "string" ||
        !this.request.repositoryIds.includes(repositoryId) ||
        typeof snapshotId !== "string" ||
        this.request.snapshotIds[repositoryId] !== snapshotId
      ) {
        return {
          allowed: false,
          reason: "File reads require an approved repository snapshot.",
        };
      }
      if (
        typeof path !== "string" ||
        /[\\:\x00-\x1f]/.test(path) ||
        path.split("/").some((part) => !part || part === "." || part === "..")
      ) {
        return {
          allowed: false,
          reason: "File paths must be canonical and repository-relative.",
        };
      }
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `Tool ${call.name} is not registered in the Omi execution policy.`,
    };
  }
}
