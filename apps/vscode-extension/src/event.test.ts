import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EngineeringEventSchema } from "@omi/contracts";
import { createIdeContextEvent } from "./event";

describe("VS Code event contract", () => {
  it("emits a versioned event with relative path metadata and no source text", () => {
    const event = createIdeContextEvent({
      workspaceId: randomUUID(),
      sessionId: randomUUID(),
      repositoryId: randomUUID(),
      sequence: 4,
      activeFile: "src/components/App.tsx",
      isDirty: true,
    });
    expect(EngineeringEventSchema.parse(event)).toEqual(event);
    expect(event.type).toBe("ide.context.changed");
    if (event.type === "ide.context.changed")
      expect(event.payload).toEqual({
        activeFile: "src/components/App.tsx",
        isDirty: true,
      });
  });
});
