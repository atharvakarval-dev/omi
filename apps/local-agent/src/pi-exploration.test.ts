import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { RepositoryEngine } from "@omi/repository-engine";
import { runPiExploration } from "./pi-exploration";

it("lets Pi choose a tool, consumes its real result, and continues until an answer", async () => {
  const index = new RepositoryEngine({ databasePath: ":memory:" });
  try {
    const database = index.getDatabase();
    const db = database.getDb();
    const repositoryId = randomUUID(),
      snapshotId = randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO repositories(id,root_path,name,created_at) VALUES(?,?,?,?)",
    ).run(repositoryId, "fixture", "Fixture", now);
    db.prepare(
      "INSERT INTO snapshots(id,repository_id,working_tree_hash,frameworks_json,stats_json,indexed_at) VALUES(?,?,?,'[]','{}',?)",
    ).run(snapshotId, repositoryId, "demo", now);
    db.prepare("INSERT INTO project_documents VALUES(?,?,?,?)").run(
      snapshotId,
      "service.toml",
      "f".repeat(64),
      "Application: outbound parcel scheduler",
    );
    const activity: string[] = [];
    const result = await runPiExploration({
      database,
      repositoryIds: [repositoryId],
      message: "What gets coordinated here?",
      modelId: "fixture",
      contextTokens: 4096,
      signal: new AbortController().signal,
      onActivity: (event) => activity.push(event.tool + ":" + event.status),
      generate: async (request) => {
        if (!request.history?.length)
          return {
            text: "",
            toolCalls: [
              {
                id: "1",
                name: "list_directory",
                arguments: { repositoryId, directory: "" },
              },
            ],
          };
        const last = request.history!.at(-1)!;
        if (last.role !== "tool")
          throw new Error("Expected a real tool result.");
        if (last.tool_name === "list_directory") {
          expect(last.content).toContain("service.toml");
          return {
            text: "",
            toolCalls: [
              {
                id: "2",
                name: "read_file",
                arguments: { repositoryId, path: "service.toml" },
              },
            ],
          };
        }
        expect(last.content).toContain("outbound parcel scheduler");
        return { text: "It schedules outbound parcels.", toolCalls: [] };
      },
    });
    expect(result.text).toBe("It schedules outbound parcels.");
    expect(result.evidence.map((item) => item.relativePath)).toEqual([
      "service.toml",
    ]);
    expect(activity).toEqual([
      "list_directory:running",
      "list_directory:completed",
      "read_file:running",
      "read_file:completed",
    ]);
    const planned = await runPiExploration({
      database,
      repositoryIds: [repositoryId],
      message: "Plan a change to the parcel scheduler",
      allowPlanning: true,
      modelId: "fixture",
      contextTokens: 4096,
      signal: new AbortController().signal,
      onActivity: () => undefined,
      generate: async (request) => {
        const result = request.history
          ?.filter((item) => item.role === "tool")
          .at(-1);
        if (!result)
          return {
            text: "",
            toolCalls: [
              {
                id: "1",
                name: "read_file",
                arguments: { repositoryId, path: "service.toml" },
              },
            ],
          };
        if (result.tool_name === "read_file")
          return {
            text: "",
            toolCalls: [
              {
                id: "2",
                name: "propose_change",
                arguments: {
                  evidenceId: JSON.parse(result.content).id,
                  description: "Rename the parcel scheduler label.",
                  expectedImpact: "Clarifies its purpose.",
                },
              },
            ],
          };
        return { text: "Proposed a label update for review.", toolCalls: [] };
      },
    });
    expect(planned.proposedChanges).toMatchObject([
      { filePath: "service.toml", operation: "modify", snapshotId },
    ]);
    expect(planned.edits).toEqual([]);
  } finally {
    index.close();
  }
});

it("lets Pi correct a denied edit using only the approved module", async () => {
  const index = new RepositoryEngine({ databasePath: ":memory:" });
  try {
    const activity: string[] = [];
    const result = await runPiExploration({
      database: index.getDatabase(),
      repositoryIds: [],
      message: "Update the greeting",
      modelId: "fixture",
      contextTokens: 4096,
      signal: new AbortController().signal,
      implementation: {
        plan: "Change the greeting literal in greet.ts",
        baseline: [
          {
            path: "greet.ts",
            source: 'export const greeting = "Hello World";\n',
            writable: true,
          },
        ],
      },
      onActivity: ({ tool, status }) => activity.push(tool + ":" + status),
      generate: async (request) => {
        const results =
          request.history?.filter((entry) => entry.role === "tool") ?? [];
        if (!results.length)
          return {
            text: "",
            toolCalls: [
              {
                id: "1",
                name: "replace_approved_text",
                arguments: {
                  path: "other.ts",
                  oldText: "Hello World",
                  newText: "Hello Omi",
                },
              },
            ],
          };
        if (results.length === 1) {
          expect(results[0].content).toContain(
            "outside the approved implementation scope",
          );
          return {
            text: "",
            toolCalls: [
              {
                id: "2",
                name: "replace_approved_text",
                arguments: {
                  path: "greet.ts",
                  oldText: "Hello World",
                  newText: "Hello Omi",
                },
              },
            ],
          };
        }
        return { text: "Staged the greeting edit.", toolCalls: [] };
      },
    });
    expect(result.edits).toEqual([
      { path: "greet.ts", source: 'export const greeting = "Hello Omi";\n' },
    ]);
    expect(activity).toContain("replace_approved_text:failed");
  } finally {
    index.close();
  }
});
