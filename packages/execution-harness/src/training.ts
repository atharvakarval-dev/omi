import type { HarnessEvent } from "./types";

export interface VerifiedTrainingExample {
  readonly executionId: string;
  readonly requirementId: string;
  readonly planRevision: number;
  readonly prompt: string;
  readonly response: string;
  readonly repositoryIds: readonly string[];
  readonly evidenceIds: readonly string[];
  readonly toolEvents: readonly HarnessEvent[];
}

export function exportVerifiedTrainingJsonl(
  examples: readonly VerifiedTrainingExample[],
): string {
  return (
    examples
      .filter(
        (example) =>
          example.response.trim().length > 0 &&
          example.toolEvents.every(
            (event) => event.type !== "error" && event.toolResult?.ok !== false,
          ),
      )
      .map((example) =>
        JSON.stringify({
          messages: [
            {
              role: "system",
              content:
                "Implement only approved repository work within Omi execution policy. Use repository evidence and produce a reviewable diff.",
            },
            { role: "user", content: example.prompt },
            { role: "assistant", content: example.response },
          ],
          metadata: {
            executionId: example.executionId,
            requirementId: example.requirementId,
            planRevision: example.planRevision,
            repositoryIds: example.repositoryIds,
            evidenceIds: example.evidenceIds,
            traceVersion: "1.0",
          },
        }),
      )
      .join("\n") + (examples.length ? "\n" : "")
  );
}
