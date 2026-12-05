import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { VisualRepositoryMatch } from "@omi/contracts";
import { ContextEngine } from "@omi/context-engine";
import type { RepositoryDatabase } from "@omi/repository-engine";

/** Maps OCR labels to local repository evidence; all visual-to-code links stay inferred. */
export async function mapVisualTextToRepositories(
  database: RepositoryDatabase,
  evidenceId: string,
  extractedText: string,
): Promise<readonly VisualRepositoryMatch[]> {
  const repositoryIds = new Set(
    database.listRepositories().map((repository) => repository.repositoryId),
  );
  if (!repositoryIds.size) return [];
  const queries = makeQueries(extractedText);
  if (!queries.length) return [];
  const context = new ContextEngine(database);
  const matches = new Map<
    string,
    {
      repositoryId: string;
      snapshotId: string;
      relativePath: string;
      symbolName?: string;
      startLine?: number;
      endLine?: number;
      score: number;
      evidence: Set<string>;
    }
  >();
  for (const query of queries) {
    try {
      const result = context.retrieve({
        schemaVersion: "1.0",
        query,
        repositoryIds: [...repositoryIds].slice(0, 50),
        kinds: ["file", "symbol", "endpoint", "api-call"],
        limit: 20,
      });
      for (const evidence of result.matches) {
        const key = [
          evidence.repositoryId,
          evidence.snapshotId,
          evidence.relativePath,
          evidence.symbolName ?? "",
        ].join("\0");
        const existing = matches.get(key);
        if (existing) {
          existing.score = Math.max(existing.score, evidence.score);
          existing.evidence.add(query);
        } else {
          matches.set(key, {
            repositoryId: evidence.repositoryId,
            snapshotId: evidence.snapshotId,
            relativePath: evidence.relativePath,
            ...(evidence.symbolName ? { symbolName: evidence.symbolName } : {}),
            ...(evidence.startLine ? { startLine: evidence.startLine } : {}),
            ...(evidence.endLine ? { endLine: evidence.endLine } : {}),
            score: evidence.score,
            evidence: new Set([query]),
          });
        }
      }
    } catch {
      // A noisy OCR phrase is one failed retrieval query, not a failed OCR job.
    }
  }
  return [...matches.values()]
    .sort((left, right) => right.score - left.score)
    .slice(0, 20)
    .map((match) => ({
      id: randomUUID(),
      repositoryId: match.repositoryId,
      snapshotId: match.snapshotId,
      relativePath: match.relativePath,
      ...(match.symbolName ? { symbolName: match.symbolName } : {}),
      ...(match.startLine ? { startLine: match.startLine } : {}),
      ...(match.endLine ? { endLine: match.endLine } : {}),
      evidenceIds: [evidenceId],
      retrievalScore: Math.max(0, Math.min(1, match.score)),
      relationship: "inferred" as const,
      evidence: `OCR labels ${[...match.evidence].slice(0, 5).join(", ")} retrieved this file or symbol in the local repository index. A text match does not prove that the source rendered the captured screen.`,
    }));
}

/** Resolve only a source path present in the requested indexed snapshot. */
export async function resolveSnapshotFile(
  database: RepositoryDatabase,
  input: {
    repositoryId: string;
    snapshotId: string;
    relativePath: string;
  },
): Promise<string> {
  if (
    input.relativePath.length > 2048 ||
    isAbsolute(input.relativePath) ||
    input.relativePath.split(/[\\/]/).some((part) => part === "..")
  )
    throw new Error("The indexed source path is invalid.");
  const repository = database.getRepository(input.repositoryId);
  if (
    !repository ||
    !database.hasSnapshotFile(
      input.repositoryId,
      input.snapshotId,
      input.relativePath,
    )
  )
    throw new Error("The file is not part of that repository snapshot.");
  const root = await realpath(repository.rootPath);
  const target = resolve(root, input.relativePath);
  assertWithin(root, target);
  const actual = await realpath(target);
  assertWithin(root, actual);
  if (!(await stat(actual)).isFile())
    throw new Error("The indexed source file is no longer available.");
  return actual;
}

function assertWithin(root: string, target: string): void {
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error("The indexed source path escaped its repository.");
}

function makeQueries(text: string): string[] {
  const cleaned = text
    .replace(/[^\p{L}\p{N}_$./:# -]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];
  const lines = text
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/[^\p{L}\p{N}_$./:# -]/gu, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((line) => line.length >= 3 && line.length <= 100);
  const terms = cleaned.match(/[\p{L}\p{N}_$./:#-]{3,}/gu)?.slice(0, 8) ?? [];
  return [...new Set([...lines.slice(0, 8), ...terms])].slice(0, 12);
}
