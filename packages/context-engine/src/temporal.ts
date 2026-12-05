export interface TemporalEvidenceEvent {
  readonly id: string;
  readonly type: string;
  readonly source: string;
  readonly sessionOffsetMs: number;
  readonly artifactId?: string;
  readonly payload?: Readonly<Record<string, unknown>>;
}
export interface RankedTemporalEvidence<T extends TemporalEvidenceEvent> {
  readonly event: T;
  readonly distanceMs: number;
  readonly relevanceScore: number;
  readonly relationship: "candidate";
}

/** Retrieves nearby screenshots and IDE context without treating time proximity as proof. */
export function retrieveTemporalEvidence<T extends TemporalEvidenceEvent>(
  events: readonly T[],
  interval: { readonly startOffsetMs: number; readonly endOffsetMs: number },
  options: { readonly toleranceMs?: number; readonly limit?: number } = {},
): readonly RankedTemporalEvidence<T>[] {
  if (
    !Number.isFinite(interval.startOffsetMs) ||
    !Number.isFinite(interval.endOffsetMs) ||
    interval.startOffsetMs < 0 ||
    interval.endOffsetMs < interval.startOffsetMs
  )
    throw new Error("The discussion time interval is invalid.");
  const tolerance = Math.max(0, options.toleranceMs ?? 15_000);
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  return events
    .filter((event) => event.source === "ide" || event.source === "screen")
    .map((event) => {
      const distanceMs =
        event.sessionOffsetMs < interval.startOffsetMs
          ? interval.startOffsetMs - event.sessionOffsetMs
          : event.sessionOffsetMs > interval.endOffsetMs
            ? event.sessionOffsetMs - interval.endOffsetMs
            : 0;
      const relevanceScore =
        distanceMs === 0
          ? 1
          : tolerance === 0 || distanceMs > tolerance
            ? 0
            : Math.max(0, 1 - distanceMs / (2 * tolerance));
      return {
        event,
        distanceMs,
        relevanceScore,
        relationship: "candidate" as const,
      };
    })
    .filter((item) => item.distanceMs <= tolerance)
    .sort(
      (left, right) =>
        right.relevanceScore - left.relevanceScore ||
        left.distanceMs - right.distanceMs ||
        left.event.sessionOffsetMs - right.event.sessionOffsetMs,
    )
    .slice(0, limit);
}
