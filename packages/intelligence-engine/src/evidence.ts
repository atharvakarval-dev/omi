import { createHash } from "node:crypto";
import type {
  EvidencePackage,
  EvidenceReference,
  EngineeringRequirement,
} from "@omi/contracts";
import { EvidencePackageSchema } from "@omi/contracts";
import type { ContextEngine } from "@omi/context-engine";
import type { RepositoryDatabase } from "@omi/repository-engine";

export interface EvidenceBuildOptions {
  readonly repositoryIds: readonly string[];
  readonly snapshotIds?: Readonly<Record<string, string>>;
  readonly tokenBudget: number;
  readonly maxReferences?: number;
}

/** Deterministically retrieves and bounds local evidence before any model call. */
export function buildEvidencePackage(
  context: ContextEngine,
  database: RepositoryDatabase,
  requirement: EngineeringRequirement,
  options: EvidenceBuildOptions,
): EvidencePackage {
  const query = [
    requirement.title,
    requirement.description,
    ...requirement.searchTerms,
  ]
    .join(" ")
    .slice(0, 1000);
  const references = new Map<string, EvidenceReference>();
  for (const repositoryId of options.repositoryIds) {
    const result = context.retrieve({
      schemaVersion: "1.0",
      repositoryIds: [repositoryId],
      query,
      limit: options.maxReferences ?? 40,
    });
    const snapshotId = options.snapshotIds?.[repositoryId];
    for (const match of result.matches) {
      if (snapshotId && match.snapshotId !== snapshotId) continue;
      const snippet = readSnippet(
        database,
        match.repositoryId,
        match.snapshotId,
        match.relativePath,
        match.startLine,
        match.endLine,
      );
      const id = createHash("sha256")
        .update(
          [
            match.repositoryId,
            match.snapshotId,
            match.relativePath,
            match.kind,
            match.symbolId ?? "",
            match.startLine ?? "",
          ].join("\0"),
        )
        .digest("hex")
        .slice(0, 32);
      references.set(id, {
        id,
        repositoryId: match.repositoryId,
        snapshotId: match.snapshotId,
        relativePath: match.relativePath,
        contentHash: match.contentHash,
        symbolId: match.symbolId,
        symbolName: match.symbolName,
        kind: match.kind,
        startLine: match.startLine,
        endLine: match.endLine,
        confidence: match.confidence,
        relationship: match.relation,
        snippet,
        explanation: match.evidence,
      });
    }
  }
  const ranked = [...references.values()].sort(
    (a, b) =>
      evidencePriority(b) - evidencePriority(a) ||
      a.relativePath.localeCompare(b.relativePath),
  );
  const selected: EvidenceReference[] = [];
  let used = 0;
  let truncated = false;
  for (const item of ranked) {
    const cost = estimateTokens(item);
    if (
      selected.length >= (options.maxReferences ?? 40) ||
      used + cost > options.tokenBudget
    ) {
      truncated = true;
      continue;
    }
    selected.push(item);
    used += cost;
  }
  return EvidencePackageSchema.parse({
    schemaVersion: "1.0",
    requirement,
    references: selected,
    estimatedTokens: used,
    tokenBudget: options.tokenBudget,
    truncated,
  });
}

function readSnippet(
  database: RepositoryDatabase,
  repositoryId: string,
  snapshotId: string,
  path: string,
  start: number | null,
  end: number | null,
): string {
  const db = database.getDb();
  const row = db
    .prepare(
      "SELECT fv.content FROM snapshots s JOIN repositories r ON r.id=s.repository_id JOIN snapshot_files sf ON sf.snapshot_id=s.id JOIN file_versions fv ON fv.id=sf.file_version_id WHERE COALESCE(r.external_id,r.id)=? AND s.id=? AND sf.relative_path=?",
    )
    .get(repositoryId, snapshotId, path) as { content: string } | undefined;
  if (!row) return "";
  const lines = row.content.split(/\r?\n/);
  const first = start ?? 1;
  const last = end ?? Math.min(lines.length, 25);
  const before = Math.max(1, first - 5);
  const after = Math.min(lines.length, last + 5);
  return lines
    .slice(before - 1, after)
    .map((line, index) => `${before + index}: ${line}`)
    .join("\n")
    .slice(0, 6000);
}
function estimateTokens(reference: EvidenceReference): number {
  return (
    Math.ceil(
      (reference.relativePath.length +
        reference.explanation.length +
        reference.snippet.length +
        (reference.symbolName?.length ?? 0)) /
        4,
    ) + 30
  );
}
function evidencePriority(item: EvidenceReference): number {
  return (
    (item.confidence === "verified" ? 100 : 50) +
    { relationship: 20, endpoint: 18, "api-call": 18, symbol: 14, file: 0 }[
      item.kind
    ]
  );
}
