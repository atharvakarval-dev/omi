import type { EvidencePackage, ProposedChange } from "@omi/contracts";
import { isSafeRelativePath } from "@omi/repository-engine";

export interface ValidationResult {
  readonly changes: ProposedChange[];
  readonly unresolvedQuestions: string[];
  readonly rejectedCount: number;
}

/** Existing-file proposals are accepted only when path, snapshot, repository, and cited evidence agree. */
export function validateProposals(
  proposals: readonly ProposedChange[],
  evidence: readonly EvidencePackage[],
  allowedRepositoryIds: readonly string[],
): ValidationResult {
  const refs = new Map(
    evidence.flatMap((item) => item.references).map((item) => [item.id, item]),
  );
  const snapshotByRepository = new Map<string, string>();
  for (const item of evidence)
    for (const ref of item.references)
      snapshotByRepository.set(ref.repositoryId, ref.snapshotId);
  const changes: ProposedChange[] = [];
  const unresolvedQuestions: string[] = [];
  let rejectedCount = 0;
  for (const proposal of proposals) {
    if (
      !allowedRepositoryIds.includes(proposal.repositoryId) ||
      !isSafeRelativePath(proposal.filePath) ||
      proposal.filePath.includes("\\")
    ) {
      rejectedCount++;
      continue;
    }
    const expectedSnapshot = snapshotByRepository.get(proposal.repositoryId);
    if (expectedSnapshot && expectedSnapshot !== proposal.snapshotId) {
      rejectedCount++;
      continue;
    }
    const cited = proposal.evidenceIds
      .map((id) => refs.get(id))
      .filter((ref) => ref !== undefined);
    if (cited.length !== proposal.evidenceIds.length) {
      rejectedCount++;
      continue;
    }
    if (proposal.operation !== "create") {
      const supportsPath = cited.some(
        (ref) =>
          ref.repositoryId === proposal.repositoryId &&
          ref.snapshotId === proposal.snapshotId &&
          ref.relativePath === proposal.filePath &&
          (!proposal.symbolId || proposal.symbolId === ref.symbolId),
      );
      if (!supportsPath) {
        rejectedCount++;
        continue;
      }
    } else if (!expectedSnapshot) {
      rejectedCount++;
      continue;
    }
    const evidenceConfidence =
      cited.length > 0 && cited.every((ref) => ref.confidence === "verified");
    changes.push({
      ...proposal,
      verification:
        proposal.operation === "create"
          ? "unverified"
          : evidenceConfidence
            ? "verified"
            : "inferred",
    });
  }
  if (rejectedCount)
    unresolvedQuestions.push(
      `${rejectedCount} proposed change(s) were omitted because their repository, snapshot, file path, or evidence reference could not be verified.`,
    );
  for (const pkg of evidence)
    if (!pkg.references.length)
      unresolvedQuestions.push(
        `No source evidence was found for requirement: ${pkg.requirement.title}.`,
      );
  return {
    changes,
    unresolvedQuestions: [...new Set(unresolvedQuestions)],
    rejectedCount,
  };
}
