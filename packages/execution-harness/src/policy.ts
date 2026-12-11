import type { HarnessExecutionRequest, HarnessToolCall } from "./types";

export type PermissionDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

export class OmiExecutionPolicy {
  constructor(private readonly request: HarnessExecutionRequest) {}

  validateToolCall(call: HarnessToolCall): PermissionDecision {
    if (
      call.name === "omi_apply_workspace_patch" ||
      call.name === "omi_run_checks"
    ) {
      return { allowed: true };
    }
    if (call.name === "omi_read_authorized_file") {
      const path =
        typeof call.arguments.path === "string" ? call.arguments.path : "";
      if (
        path.includes("..") ||
        path.startsWith("/") ||
        /^[a-zA-Z]:[\\/]/.test(path)
      )
        return {
          allowed: false,
          reason: "Absolute and traversal paths are denied.",
        };
      return { allowed: true };
    }
    if (call.name === "omi_execute_command") {
      const command =
        typeof call.arguments.command === "string"
          ? call.arguments.command.trim()
          : "";
      if (!command)
        return { allowed: false, reason: "Command must not be empty." };
      if (
        this.request.deniedCommands.some((prefix) =>
          command.toLowerCase().startsWith(prefix.toLowerCase()),
        )
      )
        return {
          allowed: false,
          reason: "Command is denied by execution policy.",
        };
      if (
        this.request.approvedCommands.length > 0 &&
        !this.request.approvedCommands.some((prefix) =>
          command.toLowerCase().startsWith(prefix.toLowerCase()),
        )
      )
        return {
          allowed: false,
          reason: "Command is outside the approved allowlist.",
        };
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `Tool ${call.name} is not registered in the Omi execution policy.`,
    };
  }
}
