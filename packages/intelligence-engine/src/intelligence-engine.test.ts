import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HardwareProfile } from "@omi/model-runtime";
import { ResourceScheduler } from "@omi/model-runtime";
import { MockProvider } from "@omi/ai-providers";
import { RepositoryEngine } from "@omi/repository-engine";
import { IntelligenceEngine } from "./intelligence-engine";

const roots: string[] = [];
const GB = 1024 ** 3;
const fixtureHardware: HardwareProfile = {
  platform: "linux",
  architecture: "x64",
  logicalCores: 8,
  cpuModel: "fixture",
  totalMemoryBytes: 16 * GB,
  availableMemoryBytes: 16 * GB,
  gpus: [],
  capturedAt: new Date().toISOString(),
};
async function createRepo(
  prefix: string,
  pkg: Record<string, string>,
  source: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ dependencies: pkg }),
  );
  for (const [path, content] of Object.entries(source))
    await writeFile(join(root, "src", path), content);
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 150,
    });
});

describe("IntelligenceEngine", () => {
  it("packages real cross-repository evidence and rejects unsupported model file references", async () => {
    const frontendRoot = await createRepo(
      "omi-intelligence-ui-",
      { react: "*" },
      { "client.tsx": `export function Client(){ return fetch("/users") }` },
    );
    const backendRoot = await createRepo(
      "omi-intelligence-api-",
      { express: "*" },
      {
        "server.ts": `import express from "express"; const app=express(); app.get("/users",(_req,res)=>res.send([]));`,
      },
    );
    const repositories = new RepositoryEngine({ databasePath: ":memory:" });
    const provider = new MockProvider(
      async (request) => {
        const prompt = JSON.parse(request.prompt) as {
          discussion?: string;
          evidence?: {
            id: string;
            repositoryId: string;
            snapshotId: string;
            relativePath: string;
            kind: string;
          }[];
        };
        const value = prompt.discussion
          ? {
              requirements: [
                {
                  id: "req-1",
                  title: "Add user pagination",
                  description:
                    "Return 20 users at a time through the users API.",
                  searchTerms: ["GET /users"],
                },
              ],
            }
          : (() => {
              const ref =
                prompt.evidence?.find((item) => item.kind === "api-call") ??
                prompt.evidence?.find((item) => item.kind === "endpoint");
              if (!ref)
                return {
                  summary: "No evidence found.",
                  changes: [],
                  unresolvedQuestions: ["No matching code evidence."],
                };
              return {
                summary:
                  "Add pagination to the client request and the server route.\nPass the page size.\nKeep results bounded.",
                changes: [
                  {
                    repositoryId: ref.repositoryId,
                    snapshotId: ref.snapshotId,
                    filePath: ref.relativePath,
                    operation: "modify",
                    description:
                      "Pass pagination parameters and handle a bounded response.",
                    expectedImpact: "Reduces result size.",
                    evidenceIds: [ref.id],
                    verification: "verified",
                  },
                  {
                    repositoryId: ref.repositoryId,
                    snapshotId: ref.snapshotId,
                    filePath: "../../outside.ts",
                    operation: "modify",
                    description: "Unsafe fabricated path.",
                    expectedImpact: "None.",
                    evidenceIds: [ref.id],
                    verification: "verified",
                  },
                ],
                unresolvedQuestions: [],
              };
            })();
        return request.schema.parse(value);
      },
      [
        {
          id: "qwen3.5:2b",
          providerId: "mock",
          displayName: "Mock Qwen 2B",
          local: true,
          supportsStructuredOutput: true,
          supportsVision: false,
        },
      ],
    );
    const scheduler = new ResourceScheduler({
      availableMemory: () => 16 * GB,
      reservedMemoryBytes: 0,
    });
    try {
      const frontend = await repositories.registerRepository(frontendRoot);
      const backend = await repositories.registerRepository(backendRoot);
      await repositories.indexRepository(frontend.repositoryId);
      await repositories.indexRepository(backend.repositoryId);
      const engine = new IntelligenceEngine({
        provider,
        database: repositories.getDatabase(),
        scheduler,
        preferredModelId: "qwen3.5:2b",
        hardwareProfiler: async () => fixtureHardware,
      });
      const result = await engine.analyze({
        schemaVersion: "1.0",
        discussion:
          "Add pagination to the users list and return 20 records at a time.",
        repositoryIds: [frontend.repositoryId, backend.repositoryId],
        maxContextTokens: 4000,
      });
      expect(result.notes).toHaveLength(1);
      expect(result.notes[0].status).toBe("partially_verified");
      expect(result.notes[0].changes).toHaveLength(1);
      expect(result.notes[0].changes[0].filePath).toBe("src/client.tsx");
      expect(
        result.notes[0].evidence.some(
          (item) =>
            item.kind === "endpoint" && item.relativePath === "src/server.ts",
        ),
      ).toBe(true);
      expect(result.notes[0].unresolvedQuestions.join(" ")).toMatch(/omitted/);
      expect(provider.calls.length).toBe(2);
      expect(provider.calls[1].prompt).not.toContain("package.json");
    } finally {
      await scheduler.dispose();
      repositories.close();
    }
  });

  it("returns useful retrieval and an explicit model-unavailable state when no model is installed", async () => {
    const root = await createRepo(
      "omi-no-model-",
      { react: "*" },
      {
        "page.tsx": `export function UsersPage(){ return <main>Users</main> }`,
      },
    );
    const repositories = new RepositoryEngine({ databasePath: ":memory:" });
    try {
      const repository = await repositories.registerRepository(root);
      await repositories.indexRepository(repository.repositoryId);
      const provider = new MockProvider(
        async (request) =>
          request.schema.parse({
            requirements: [
              {
                id: "req-1",
                title: "Improve users page",
                description: "Improve the users page",
                searchTerms: ["UsersPage"],
              },
            ],
          }),
        [],
      );
      const engine = new IntelligenceEngine({
        provider,
        database: repositories.getDatabase(),
        hardwareProfiler: async () => fixtureHardware,
      });
      const result = await engine.analyze({
        schemaVersion: "1.0",
        discussion: "Improve the users page.",
        repositoryIds: [repository.repositoryId],
        maxContextTokens: 1000,
      });
      expect(result.modelAvailable).toBe(false);
      expect(result.notes[0].status).toBe("model_unavailable");
      expect(result.notes[0].evidence.length).toBeGreaterThan(0);
      expect(
        result.notes[0].changes.every(
          (item) => item.operation === "investigate",
        ),
      ).toBe(true);
    } finally {
      repositories.close();
    }
  });

  it("defers a reasoning job under memory pressure", async () => {
    const root = await createRepo(
      "omi-deferred-",
      { react: "*" },
      { "page.tsx": `export function Page(){ return <main>Hi</main> }` },
    );
    const repositories = new RepositoryEngine({ databasePath: ":memory:" });
    try {
      const repository = await repositories.registerRepository(root);
      await repositories.indexRepository(repository.repositoryId);
      const provider = new MockProvider(
        async (request) =>
          request.schema.parse({
            requirements: [
              {
                id: "req-1",
                title: "Change page",
                description: "Change page",
                searchTerms: ["Page"],
              },
            ],
          }),
        [
          {
            id: "qwen3.5:2b",
            providerId: "mock",
            displayName: "Qwen 2B",
            local: true,
            supportsStructuredOutput: true,
            supportsVision: false,
          },
        ],
      );
      const scheduler = new ResourceScheduler({
        availableMemory: () => 1 * GB,
        reservedMemoryBytes: 1 * GB,
      });
      const engine = new IntelligenceEngine({
        provider,
        database: repositories.getDatabase(),
        scheduler,
        hardwareProfiler: async () => fixtureHardware,
      });
      const result = await engine.analyze({
        schemaVersion: "1.0",
        discussion: "Change the page.",
        repositoryIds: [repository.repositoryId],
        maxContextTokens: 1000,
      });
      expect(result.deferred).toBe(true);
      await scheduler.dispose();
    } finally {
      repositories.close();
    }
  });
});
