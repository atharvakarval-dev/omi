import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { OllamaProvider } from "@omi/ai-providers";
import type { EngineeringNote } from "@omi/contracts";
import { proposeFromNote } from "./proposal";

const file = {
  repositoryId: randomUUID(),
  snapshotId: randomUUID(),
  path: "src/filter.ts",
};
const note: EngineeringNote = {
  schemaVersion: "1.0",
  id: randomUUID(),
  requirementId: "filter",
  summary: "Add a category filter.",
  changes: [],
  unresolvedQuestions: [],
  status: "verified",
  model: null,
  createdAt: new Date().toISOString(),
  evidence: [
    {
      ...file,
      id: "example",
      relativePath: file.path,
      contentHash: "0".repeat(64),
      symbolId: null,
      symbolName: null,
      kind: "file",
      startLine: 1,
      endLine: 1,
      confidence: "verified",
      relationship: null,
      snippet: "export const categories = [];",
      explanation: "Filter fixture",
    },
  ],
};

it("delivers the selected excerpt as an Ollama tool reply and returns a reviewable plan", async () => {
  let turns = 0;
  const ollama = new OllamaProvider({
    fetch: async (_url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      if (++turns === 1) {
        expect(messages[1].content).toContain(note.summary);
        return Response.json({
          message: {
            content: "",
            tool_calls: [
              {
                function: { name: "omi_read_authorized_file", arguments: file },
              },
            ],
          },
        });
      }
      expect(messages.at(-2).tool_calls[0].function.arguments).toEqual(file);
      expect(messages.at(-1)).toMatchObject({
        role: "tool",
        tool_name: "omi_read_authorized_file",
      });
      expect(JSON.parse(messages.at(-1).content).output).toEqual(
        note.evidence[0]!.snippet,
      );
      return Response.json({
        message: {
          content: "Update the filter and test the category selection.",
        },
      });
    },
  });
  const result = await proposeFromNote(
    note,
    "fixture",
    ollama,
    AbortSignal.timeout(5000),
  );
  expect(turns).toBe(2);
  expect(result.status).toBe("awaiting_final_review");
  expect(result.proposal).toContain("category selection");
});

it("refuses another path in the same repository snapshot", async () => {
  const ollama = new OllamaProvider({
    fetch: async () =>
      Response.json({
        message: {
          tool_calls: [
            {
              function: {
                name: "omi_read_authorized_file",
                arguments: { ...file, path: "other.ts" },
              },
            },
          ],
        },
      }),
  });
  await expect(
    proposeFromNote(note, "fixture", ollama, AbortSignal.timeout(5000)),
  ).rejects.toThrow("outside the selected note");
});
