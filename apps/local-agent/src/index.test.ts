import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, sanitizeRemoteUrl } from "./index";

const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) =>
        rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 150,
        }),
      ),
  );
});

describe("local repository index", () => {
  it("writes a local hash inventory and skips dependency folders", async () => {
    const root = await mkdtemp(join(tmpdir(), "omi-index-"));
    temporaryDirectories.push(root);
    await mkdir(join(root, "src"));
    await mkdir(join(root, "node_modules", "secret-package"), {
      recursive: true,
    });
    await writeFile(join(root, "src", "app.ts"), "export const answer = 42;");
    await writeFile(
      join(root, "node_modules", "secret-package", "ignored.js"),
      "ignored",
    );

    const result = await indexRepository(root);
    expect(result.files.map((file) => file.path)).toEqual(["src/app.ts"]);
    const saved = JSON.parse(
      await readFile(join(root, ".omi", "index.json"), "utf8"),
    ) as typeof result;
    expect(saved.files[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(await readFile(join(root, ".omi", ".gitignore"), "utf8")).toContain(
      "*",
    );
  });

  it("removes embedded credentials and query strings from remote metadata", () => {
    expect(
      sanitizeRemoteUrl(
        "https://user:secret@example.com/org/repo?token=hidden",
      ),
    ).toBe("https://example.com/org/repo");
  });
});
