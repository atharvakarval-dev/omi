import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  indexRepository,
  linkRepository,
  registerRepository,
  reportRepositorySnapshot,
  searchRepositories,
} from "./index";

const execFileAsync = promisify(execFile);

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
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
      "Usage: omi-agent index <repository-path> | omi-agent search <repository-id> <query>",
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
