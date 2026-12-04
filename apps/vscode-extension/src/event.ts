import { randomUUID } from "node:crypto";
import type { EngineeringEvent } from "@omi/contracts";

export function createIdeContextEvent(input: {
  workspaceId: string;
  sessionId: string;
  repositoryId: string;
  sequence: number;
  activeFile: string;
  isDirty: boolean;
}): EngineeringEvent {
  return {
    id: randomUUID(),
    schemaVersion: "1.0",
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    source: "vscode",
    sequence: input.sequence,
    occurredAt: new Date().toISOString(),
    repositoryContext: { repositoryId: input.repositoryId },
    type: "ide.context.changed",
    payload: {
      activeFile: input.activeFile.slice(0, 2048),
      isDirty: input.isDirty,
    },
  };
}
