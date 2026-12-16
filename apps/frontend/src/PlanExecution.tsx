import { useEffect, useState } from "react";
import type {
  ImplementationApprovalPreview,
  ImplementationEvent,
  ImplementationExecution,
} from "@omi/contracts";
import {
  approveImplementation,
  controlImplementation,
  getImplementation,
  getImplementationByNote,
  previewImplementation,
} from "./api";

const statusText = {
  queued: "Queued",
  initializing: "Preparing workspace",
  executing: "Implementing",
  verifying: "Verifying",
  completed: "Verified",
  blocked: "Blocked",
  failed: "Failed",
  interrupted: "Interrupted",
  cancelled: "Stopped",
};
const tracksActivity = (state: ImplementationExecution["state"]) =>
  ["queued", "initializing", "executing", "verifying"].includes(state);
const errorMessage = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "Could not reach the local execution worker.";

export function PlanExecution({
  jobId,
  noteId,
  planText,
  editing,
  onApproved,
}: {
  jobId: string;
  noteId: string;
  planText: string;
  editing: boolean;
  onApproved: (execution: ImplementationExecution) => void;
}) {
  const [execution, setExecution] = useState<ImplementationExecution>();
  const [preview, setPreview] = useState<{
    planText: string;
    value: ImplementationApprovalPreview;
  }>();
  const [events, setEvents] = useState<ImplementationEvent[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [lookUp, reconnect] = useState(0);
  const [pollRevision, repoll] = useState(0);
  const executionId = execution?.id;

  useEffect(() => {
    if (executionId || editing || !planText.trim()) return;
    let live = true;
    setPreview(undefined);
    setError(undefined);
    void (async () => {
      try {
        const existing = await getImplementationByNote(jobId, noteId);
        if (!live) return;
        if (existing) {
          setExecution(existing);
          return;
        }
        const value = await previewImplementation({
          schemaVersion: "2.0",
          jobId,
          noteId,
          planText,
        });
        if (live) setPreview({ planText, value });
      } catch (reason) {
        if (live) setError(errorMessage(reason));
      }
    })();
    return () => {
      live = false;
    };
  }, [executionId, jobId, noteId, planText, editing, lookUp]);

  useEffect(() => {
    if (!executionId) return;
    let live = true;
    let cursor = 0;
    let timer: number | undefined;
    const update = async () => {
      try {
        const page = await getImplementation(executionId, cursor);
        if (!live) return;
        setExecution(page.execution);
        setError(undefined);
        if (page.events.length) {
          cursor = page.events.at(-1)!.sequence;
          setEvents((prior) => [
            ...prior.filter((item) => item.sequence < page.events[0].sequence),
            ...page.events,
          ]);
        }
        if (page.events.length === 100 || tracksActivity(page.execution.state))
          timer = window.setTimeout(
            () => void update(),
            page.events.length === 100 ? 0 : 750,
          );
      } catch (reason) {
        if (!live) return;
        setError(errorMessage(reason));
        timer = window.setTimeout(() => void update(), 4000);
      }
    };
    void update();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [executionId, pollRevision]);

  async function approve() {
    if (!preview || preview.planText !== planText || busy || editing) return;
    setBusy(true);
    setError(undefined);
    try {
      const next = await approveImplementation({
        schemaVersion: "2.0",
        jobId,
        noteId,
        planText,
        digest: preview.value.digest,
      });
      setExecution(next);
      onApproved(next);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  async function control(action: "retry" | "cancel") {
    if (!executionId || busy) return;
    setBusy(true);
    try {
      const next = await controlImplementation(executionId, action);
      setExecution(next);
      setError(undefined);
      setStopping(action === "cancel" && tracksActivity(next.state));
      repoll((revision) => revision + 1);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  if (!execution)
    return (
      <section className="planExecution" aria-label="Approve implementation">
        {editing ? (
          <p>Finish editing to review the execution scope.</p>
        ) : preview ? (
          <>
            <h3>Execution scope</h3>
            <p>
              {preview.value.repositoryName} · commit{" "}
              <code>{preview.value.scope.baseCommit.slice(0, 12)}</code>
            </p>
            <p>Editable files · {preview.value.scope.writable.join(", ")}</p>
            <p>
              Verification ·{" "}
              {"kind" in preview.value.scope
                ? `offline install, dependency build, ${preview.value.scope.packageName} typecheck and tests`
                : preview.value.scope.tests.join(", ")}
            </p>
            <p>
              Omi will work in an isolated Git checkout and leave your current
              changes in place.
            </p>
            <button
              className="button intelligenceSend"
              disabled={busy || preview.planText !== planText}
              onClick={() => void approve()}
            >
              {busy ? "Starting execution…" : "Approve plan"}
            </button>
          </>
        ) : !error && planText.trim() ? (
          <p role="status">Checking repository scope…</p>
        ) : null}
        {error && (
          <div role="alert">
            <p>{error}</p>
            <button
              className="button secondary"
              onClick={() => reconnect((count) => count + 1)}
            >
              Refresh approval status
            </button>
          </div>
        )}
      </section>
    );

  const report = execution.report;
  const elapsed = Math.max(
    0,
    Math.round(
      (Date.parse(events.at(-1)?.at ?? execution.updatedAt) -
        Date.parse(execution.createdAt)) /
        1000,
    ),
  );
  return (
    <section className="planExecution" aria-label="Implementation progress">
      <header>
        <h3>Implementation progress</h3>
        <span
          className="planExecutionStatus"
          role="status"
          data-state={execution.state}
        >
          {error ? "Connection interrupted" : statusText[execution.state]}
        </span>
      </header>
      <p>{execution.objective}</p>
      <p className="intelligenceHint">
        Plan approved · Local execution · {elapsed}s recorded
      </p>
      {execution.error && <p role="alert">{execution.error}</p>}
      {error && <p role="alert">{error} Reconnecting to the local worker…</p>}
      {events.length > 0 && (
        <ol className="planExecutionEvents" aria-label="Agent activity">
          {events.map((event) => (
            <li key={event.eventId}>
              <span>{event.message}</span>
              {event.path && <code>{event.path}</code>}
            </li>
          ))}
        </ol>
      )}
      {report && (
        <div>
          <h4>Verification results</h4>
          <p>
            {report.changed.length} file(s) · +{report.addedLines} / −
            {report.removedLines} lines
          </p>
          <ul>
            {report.tests.map((test) => (
              <li key={test.test}>
                {test.passed ? "Passed" : "Failed"} · {test.test} ·{" "}
                {test.detail}
              </li>
            ))}
          </ul>
          {report.workspacePath && (
            <p>
              Review and transfer the changes from{" "}
              <code>{report.workspacePath}</code>.
            </p>
          )}
          <details className="intelligenceEvidence">
            <summary>Review implementation diff</summary>
            <pre>{report.diff}</pre>
          </details>
        </div>
      )}
      {tracksActivity(execution.state) && (
        <button
          className="button secondary"
          disabled={busy || stopping}
          onClick={() => void control("cancel")}
        >
          {stopping ? "Stopping…" : "Stop execution"}
        </button>
      )}
      {execution.state === "blocked" && (
        <div className="intelligenceActions">
          <button
            className="button secondary"
            disabled={busy}
            onClick={() => void control("retry")}
          >
            Retry execution
          </button>
          <button
            className="button secondary"
            disabled={busy}
            onClick={() => void control("cancel")}
          >
            Cancel execution
          </button>
        </div>
      )}
    </section>
  );
}
