import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  indexRepository,
  linkRepository,
  registerRepository,
  reportRepositorySnapshot,
  searchRepositories,
} from "./index";
import { startLocalAgentServer } from "./local-server";
import { createIntelligenceRuntime } from "./intelligence";
import { runLocalProposal } from "./proposal";
import { readFile } from "node:fs/promises";
import { preparePatchReview, runApprovedPatch } from "@omi/execution-harness";

const execFileAsync = promisify(execFile);

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const [command, ...args] = argv[0] === "--" ? argv.slice(1) : argv;
  if (command === "review-patch") {
    const [repo, file, flag, digest] = args;
    if (
      !repo ||
      !file ||
      !(
        args.length === 2 ||
        (args.length === 4 && flag === "--approve" && digest)
      )
    ) {
      throw new Error(
        "Usage: omi-agent review-patch <repository> <plan.json> [--approve <digest>]",
      );
    }
    const raw: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!digest) {
      console.info(JSON.stringify(preparePatchReview(repo, raw), null, 2));
      return;
    }
    const report = await runApprovedPatch(repo, raw, digest);
    console.info(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
    return;
  }
  if (command === "propose") {
    if (args.length !== 1 || !args[0])
      throw new Error("Usage: omi-agent propose <engineering-note-id>");
    console.info(JSON.stringify(await runLocalProposal(args[0]), null, 2));
    return;
  }
  if (command === "serve") {
    const running = await startLocalAgentServer();
    console.info(
      JSON.stringify({
        localAgent: `http://127.0.0.1:${running.port}`,
        token: running.token,
        note: "Keep this token private. Source code and engineering notes remain local.",
      }),
    );
    const close = () => {
      void running.close().finally(() => process.exit(0));
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
    return;
  }
  if (command === "models") {
    const runtime = createIntelligenceRuntime();
    try {
      console.info(
        JSON.stringify(await runtime.intelligence.health(), null, 2),
      );
    } finally {
      await runtime.close();
    }
    return;
  }
  if (command === "status") {
    const [jobId] = args;
    if (!jobId) {
      console.info("Usage: omi-agent status <job-id>");
      process.exitCode = 2;
      return;
    }
    const runtime = createIntelligenceRuntime();
    try {
      const job = runtime.store.get(jobId);
      if (!job) {
        console.error("Analysis job not found.");
        process.exitCode = 1;
      } else console.info(JSON.stringify(job, null, 2));
    } finally {
      await runtime.close();
    }
    return;
  }
  if (command === "cancel") {
    const [jobId] = args;
    const token = process.env.OMI_AGENT_TOKEN;
    const apiUrl = process.env.OMI_AGENT_URL ?? "http://127.0.0.1:4711";
    if (!jobId || !token) {
      console.info(
        "Usage: set OMI_AGENT_TOKEN, then omi-agent cancel <job-id>",
      );
      process.exitCode = 2;
      return;
    }
    const response = await fetch(
      new URL(`/api/v1/intelligence/jobs/${encodeURIComponent(jobId)}`, apiUrl),
      {
        method: "DELETE",
        headers: { Authorization: "Bearer " + token },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) {
      console.error(`Cancellation request failed (${response.status}).`);
      process.exitCode = 1;
    } else console.info("Cancellation requested.");
    return;
  }
  if (command === "analyze") {
    const [repoList, ...discussionParts] = args;
    const discussion = discussionParts.join(" ").trim();
    const repositoryIds = (repoList ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    if (!repositoryIds.length || !discussion) {
      console.info(
        'Usage: omi-agent analyze <repository-id[,repository-id]> "<technical discussion>"',
      );
      process.exitCode = 2;
      return;
    }
    const runtime = createIntelligenceRuntime();
    try {
      const job = runtime.jobs.submit({
        schemaVersion: "1.0",
        discussion,
        repositoryIds,
        maxContextTokens: 4000,
      });
      let current = job;
      while (["queued", "running", "deferred"].includes(current.state)) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        current = runtime.jobs.get(job.id) ?? current;
      }
      console.info(JSON.stringify(current, null, 2));
      if (current.state === "failed") process.exitCode = 1;
    } finally {
      await runtime.close();
    }
    return;
  }
  if (command === "search") {
    const [repositoryId, ...queryParts] = args;
    const query = queryParts.join(" ").trim();
    if (!repositoryId || !query) {
      console.info("Usage: omi-agent search <repository-id> <query>");
      process.exitCode = 2;
      return;
    }
    console.info(
      JSON.stringify(await searchRepositories([repositoryId], query), null, 2),
    );
    return;
  }
  const [rootPath] = args;
  if (command !== "index" || !rootPath) {
    console.info(
      "Commands: serve | models | index <path> | search <repo-id> <query> | analyze <repo-id[,id]> <discussion> | review-patch <repo> <plan.json> [--approve <digest>] | status <job-id> | cancel <job-id>",
    );
    process.exitCode = 2;
    return;
  }
  const index = await indexRepository(rootPath);
  console.info(
    JSON.stringify(
      {
        repository: index.name,
        branch: index.branch ?? null,
        commitSha: index.commitSha ?? null,
        fileCount: index.fileCount,
        skippedLargeFileCount: index.skippedLargeFileCount,
        inventoryHash: index.inventoryHash,
        localIndexPath: index.rootPath + "/.omi/index.json",
      },
      null,
      2,
    ),
  );

  const apiUrl = process.env.OMI_API_URL;
  const installationToken = process.env.OMI_INSTALLATION_TOKEN;
  if (apiUrl && installationToken) {
    let remoteUrl: string | undefined;
    try {
      remoteUrl = (
        await execFileAsync(
          "git",
          ["-C", index.rootPath, "remote", "get-url", "origin"],
          { timeout: 3000 },
        )
      ).stdout.trim();
    } catch {
      /* Local-only repositories are supported. */
    }
    const registered = await registerRepository(
      { apiUrl, installationToken },
      index,
      remoteUrl,
    );
    await linkRepository(index.rootPath, registered.id);
    await reportRepositorySnapshot(
      { apiUrl, installationToken },
      registered.id,
      index,
    );
    console.info(
      "Connected repository " +
        registered.name +
        " (" +
        registered.id +
        "). Only repository metadata was uploaded.",
    );
  } else {
    console.info(
      "Local-only index created. Set OMI_API_URL and OMI_INSTALLATION_TOKEN to register metadata with Omi.",
    );
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "Repository indexing failed.",
  );
  process.exitCode = 1;
});
