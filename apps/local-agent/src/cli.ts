import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { indexRepository, registerRepository } from "./index";

const execFileAsync = promisify(execFile);

async function main(): Promise<void> {
  const [command, rootPath] = process.argv.slice(2);
  if (command !== "index" || !rootPath) {
    console.info("Usage: omi-agent index <repository-path>");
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
