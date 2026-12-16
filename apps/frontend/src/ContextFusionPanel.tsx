import { useEffect, useRef, useState } from "react";
import type { EngineeringContextPackage } from "@omi/contracts";

export function ContextFusionPanel({
  sessionId,
  onAskMeeting,
}: {
  readonly sessionId: string;
  readonly onAskMeeting?: (id: string) => void;
}) {
  const desktop = window.omiDesktop;
  const [pkg, setPkg] = useState<EngineeringContextPackage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const refresh = async () => {
    const result = await desktop?.getContextFusion(sessionId);
    setPkg(result ?? null);
  };
  useEffect(() => {
    void refresh().catch((e) =>
      setError(
        e instanceof Error ? e.message : "Could not load discussion context.",
      ),
    );
  }, [sessionId]);
  const build = async () => {
    if (!desktop) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      setPkg(await desktop.buildContextFusion(sessionId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Context fusion failed.");
    } finally {
      setBusy(false);
    }
  };
  const analyze = async (segmentId: string) => {
    if (!desktop || !pkg) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const job = await desktop.analyzeContextSegment(sessionId, segmentId);
      setNotice(
        "Local analysis queued (" +
          job.id +
          "). Open Intelligence to follow its progress.",
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not submit this discussion.",
      );
    } finally {
      setBusy(false);
    }
  };
  const saveEdit = async () => {
    if (!desktop || !pkg || !editing) return;
    setBusy(true);
    setError(undefined);
    try {
      setPkg(
        await desktop.editContextSegment(sessionId, editing.id, editing.text),
      );
      setEditing(undefined);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Could not save discussion correction.",
      );
    } finally {
      setBusy(false);
    }
  };
  const splitEdit = async () => {
    if (!desktop || !editing) return;
    const splitAt = editorRef.current?.selectionStart ?? -1;
    setBusy(true);
    setError(undefined);
    try {
      setPkg(
        await desktop.splitContextSegment(
          sessionId,
          editing.id,
          editing.text,
          splitAt,
        ),
      );
      setEditing(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not split discussion.");
    } finally {
      setBusy(false);
    }
  };
  const mergeWithPrevious = async (index: number) => {
    if (!desktop || !pkg || index < 1) return;
    setBusy(true);
    setError(undefined);
    try {
      setPkg(
        await desktop.mergeContextSegments(sessionId, [
          pkg.segments[index - 1]!.id,
          pkg.segments[index]!.id,
        ]),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not merge discussions.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel contextFusionPanel">
      <div className="sectionHeading">
        <div>
          <h2>Engineering context</h2>
          <p>
            Correlate transcript, screenshots, IDE activity and indexed code on
            this device.
          </p>
        </div>
        {onAskMeeting && (
          <button
            className="button secondary"
            onClick={() => onAskMeeting(sessionId)}
          >
            Ask about this meeting
          </button>
        )}
        <button
          className="button primary"
          disabled={busy}
          onClick={() => void build()}
        >
          {busy ? "Working…" : pkg ? "Rebuild context" : "Build context"}
        </button>
      </div>
      {error && (
        <p role="alert" className="errorText">
          {error}
        </p>
      )}
      {notice && <p className="mutedText">{notice}</p>}
      {!pkg ? (
        <p className="emptyState">
          Build a local context package after transcription is ready.
        </p>
      ) : (
        <>
          <div className="contextMeta">
            <span className={"statusPill " + pkg.status}>{pkg.status}</span>
            <span>Revision {pkg.revision}</span>
            <span>{pkg.segments.length} discussions</span>
            <span>~{pkg.estimatedTokens} tokens</span>
          </div>
          {pkg.status === "stale" && (
            <p className="errorText">
              Source evidence changed or was removed. Rebuild before analysis.
            </p>
          )}
          {pkg.segments.map((segment, segmentIndex) => {
            const evidence = pkg.evidence.filter(
              (item) =>
                item.sessionOffsetMs >= segment.startOffsetMs - 30_000 &&
                item.sessionOffsetMs <= segment.endOffsetMs + 30_000,
            );
            const refs = pkg.references.filter((item) =>
              item.candidates.some((candidate) =>
                candidate.evidenceIds.some((id) =>
                  evidence.some((source) => source.id === id),
                ),
              ),
            );
            return (
              <article className="contextSegment" key={segment.id}>
                <header>
                  <div>
                    <h3>{segment.title}</h3>
                    <small>
                      {formatTime(segment.startOffsetMs)}–
                      {formatTime(segment.endOffsetMs)} ·{" "}
                      {segment.technical
                        ? "Engineering discussion"
                        : "General discussion"}
                      {segment.manuallyEdited ? " · reviewed" : ""}
                    </small>
                  </div>
                  <div className="contextSegmentActions">
                    {segmentIndex > 0 && (
                      <button
                        className="button"
                        disabled={busy || pkg.status === "stale"}
                        onClick={() => void mergeWithPrevious(segmentIndex)}
                      >
                        Merge with previous
                      </button>
                    )}
                    <button
                      className="button"
                      disabled={busy || pkg.status === "stale"}
                      onClick={() =>
                        setEditing({ id: segment.id, text: segment.transcript })
                      }
                    >
                      Review text
                    </button>
                    <button
                      className="button"
                      disabled={busy || pkg.status === "stale"}
                      onClick={() => void analyze(segment.id)}
                    >
                      Generate implementation plan
                    </button>
                  </div>
                </header>
                {editing?.id === segment.id ? (
                  <div className="contextEditor">
                    <textarea
                      ref={editorRef}
                      className="textInput"
                      rows={5}
                      maxLength={30000}
                      value={editing.text}
                      onChange={(event) =>
                        setEditing({ ...editing, text: event.target.value })
                      }
                    />
                    <button
                      className="button primary"
                      disabled={busy}
                      onClick={() => void saveEdit()}
                    >
                      Save correction
                    </button>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() => void splitEdit()}
                    >
                      Split at cursor
                    </button>
                    <button
                      className="button"
                      onClick={() => setEditing(undefined)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <p className="contextTranscript">
                    {segment.summary || segment.transcript}
                  </p>
                )}
                <div className="contextEvidence">
                  <strong>Evidence and provenance</strong>
                  <div>
                    {evidence.slice(0, 12).map((item) => (
                      <span key={item.id} title={item.excerpt}>
                        {item.source} · {item.confidence} ·{" "}
                        {formatTime(item.sessionOffsetMs)}
                      </span>
                    ))}
                  </div>
                </div>
                {refs.length > 0 && (
                  <div className="contextEvidence">
                    <strong>Source references</strong>
                    {refs.map((reference) => (
                      <div className="contextReference" key={reference.id}>
                        <span>
                          {reference.text} · {reference.status}
                        </span>
                        {reference.candidates
                          .slice(0, 3)
                          .map((candidate, index) => (
                            <span key={index}>
                              {candidate.relativePath ??
                                candidate.symbolName ??
                                "Repository candidate"}
                              {candidate.confidence === "verified" && (
                                <button
                                  className="textButton"
                                  onClick={() =>
                                    void desktop
                                      ?.openContextFile(candidate)
                                      .catch((e) =>
                                        setError(
                                          e instanceof Error
                                            ? e.message
                                            : "Could not open source file.",
                                        ),
                                      )
                                  }
                                >
                                  Open
                                </button>
                              )}
                            </span>
                          ))}
                      </div>
                    ))}
                  </div>
                )}
                {pkg.unresolved.length > 0 && (
                  <details className="contextIssues">
                    <summary>
                      {pkg.unresolved.length} unresolved reference(s)
                    </summary>
                    {pkg.unresolved.slice(0, 20).map((item) => (
                      <p key={item}>{item}</p>
                    ))}
                  </details>
                )}
              </article>
            );
          })}
        </>
      )}
    </section>
  );
}
function formatTime(value: number): string {
  const seconds = Math.floor(value / 1000);
  return (
    Math.floor(seconds / 60)
      .toString()
      .padStart(2, "0") +
    ":" +
    (seconds % 60).toString().padStart(2, "0")
  );
}
