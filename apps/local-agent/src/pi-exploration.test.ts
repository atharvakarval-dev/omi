import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { RepositoryEngine } from "@omi/repository-engine";
import { runPiExploration } from "./pi-exploration";

it("lets Pi choose a tool, consumes its real result, and continues until an answer", async () => {
  const index = new RepositoryEngine({ databasePath: ":memory:" });
  try {
    const database = index.getDatabase();
    const db = database.getDb();
    const repositoryId = randomUUID(), snapshotId = randomUUID();
    const now = new Date().toISOString();
    db.prepare("INSERT INTO repositories(id,root_path,name,created_at) VALUES(?,?,?,?)").run(repositoryId,"fixture","Fixture",now);
    db.prepare("INSERT INTO snapshots(id,repository_id,working_tree_hash,frameworks_json,stats_json,indexed_at) VALUES(?,?,?,'[]','{}',?)").run(snapshotId,repositoryId,"demo",now);
    db.prepare("INSERT INTO project_documents VALUES(?,?,?,?)").run(snapshotId,"service.toml","f".repeat(64),"Application: outbound parcel scheduler");
    const activity: string[] = [];
    const result = await runPiExploration({
      database, repositoryIds: [repositoryId], message: "What gets coordinated here?",
      modelId: "fixture", contextTokens: 4096, signal: new AbortController().signal,
      onActivity: (event) => activity.push(event.tool + ":" + event.status),
      generate: async (request) => {
        if (!request.history?.length) return { text: "", toolCalls: [{ id: "1", name: "list_directory", arguments: { repositoryId, directory: "" } }] };
        const last = request.history!.at(-1)!;
        if (last.role !== "tool") throw new Error("Expected a real tool result.");
        if (last.tool_name === "list_directory") {
          expect(last.content).toContain("service.toml");
          return { text: "", toolCalls: [{ id: "2", name: "read_file", arguments: { repositoryId, path: "service.toml" } }] };
        }
        expect(last.content).toContain("outbound parcel scheduler");
        return { text: "It schedules outbound parcels.", toolCalls: [] };
      },
    });
    expect(result.text).toBe("It schedules outbound parcels.");
    expect(result.evidence.map((item) => item.relativePath)).toEqual(["service.toml"]);
    expect(activity).toEqual(["list_directory:running","list_directory:completed","read_file:running","read_file:completed"]);
  } finally { index.close(); }
});
