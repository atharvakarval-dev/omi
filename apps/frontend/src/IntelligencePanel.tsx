import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { IntelligenceJob } from "@omi/contracts";
import {
  cancelIntelligenceJob,
  getIntelligenceJob,
  getLocalAgentModels,
  getLocalAgentToken,
  getLocalAgentUrl,
  getLocalRepositories,
  saveLocalAgentToken,
  saveLocalAgentUrl,
  submitDiscussionAnalysis,
  type LocalAgentModels,
  type LocalRepository,
} from "./api";

export function IntelligencePanel() {
  const [localToken, setLocalToken] = useState(getLocalAgentToken);
  const [tokenDraft, setTokenDraft] = useState(localToken);
  const [endpoint, setEndpoint] = useState(getLocalAgentUrl);
  const [endpointDraft, setEndpointDraft] = useState(endpoint);
  const [repositories, setRepositories] = useState<LocalRepository[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [models, setModels] = useState<LocalAgentModels>();
  const [discussion, setDiscussion] = useState("");
  const [job, setJob] = useState<IntelligenceJob>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const desktopAvailable = Boolean(window.omiDesktop);

  const refresh = async () => {
    if (!localToken && !desktopAvailable) return;
    try {
      const [nextModels, nextRepositories] = await Promise.all([
        getLocalAgentModels(),
        getLocalRepositories(),
      ]);
      setModels(nextModels);
      setRepositories(nextRepositories);
      setError(undefined);
    } catch (err) {
      setModels(undefined);
      setError(err instanceof Error ? err.message : "Local agent unavailable.");
    }
  };

  useEffect(() => {
    void refresh();
  }, [localToken, endpoint]);
  useEffect(() => {
    if (!job || !["queued", "running"].includes(job.state)) return;
    const timer = window.setTimeout(() => {
      void getIntelligenceJob(job.id)
        .then(setJob)
        .catch((err: unknown) =>
          setError(
            err instanceof Error
              ? err.message
              : "Could not read analysis status.",
          ),
        );
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [job]);

  const connect = (event: FormEvent) => {
    event.preventDefault();
    saveLocalAgentUrl(endpointDraft);
    saveLocalAgentToken(tokenDraft);
    setEndpoint(endpointDraft.trim().replace(/\/$/, ""));
    setLocalToken(tokenDraft.trim());
  };
  const runAnalysis = async () => {
    if (!discussion.trim() || !selected.length) return;
    setBusy(true);
    try {
      const next = await submitDiscussionAnalysis({
        schemaVersion: "1.0",
        discussion: discussion.trim(),
        repositoryIds: selected,
        maxContextTokens: 4000,
      });
      setJob(next);
      setError(undefined);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not submit discussion.",
      );
    } finally {
      setBusy(false);
    }
  };
  const analyze = (event: FormEvent) => {
    event.preventDefault();
    void runAnalysis();
  };
  const cancel = async () => {
    if (!job) return;
    try {
      await cancelIntelligenceJob(job.id);
      setJob(await getIntelligenceJob(job.id));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not cancel analysis.",
      );
    }
  };

  return (
    <section className="page intelligencePage">
      <div className="pageHeader">
        <div>
          <span className="kicker">LOCAL INTELLIGENCE</span>
          <h1>Engineering analysis</h1>
          <p>
            Turn a technical discussion into a small, evidence-linked change
            proposal. Source and notes stay on this machine.
          </p>
        </div>
      </div>

      {!desktopAvailable && (
        <form className="panel localAgentConnect" onSubmit={connect}>
          <div>
            <span className="kicker">LOCAL AGENT</span>
            <h2>{models ? "Agent connected" : "Connect the local agent"}</h2>
            <p>
              Start <code>omi-agent serve</code> in a terminal, then paste its
              token. The token remains in this browser tab.
            </p>
          </div>
          <div className="formRow">
            <input
              className="textInput"
              aria-label="Local agent URL"
              value={endpointDraft}
              onChange={(event) => setEndpointDraft(event.target.value)}
              placeholder="http://127.0.0.1:4711"
            />
            <input
              className="textInput"
              aria-label="Local agent token"
              type="password"
              value={tokenDraft}
              onChange={(event) => setTokenDraft(event.target.value)}
              placeholder="Local agent token"
              autoComplete="off"
            />
            <button className="button primary">Connect</button>
            <button
              type="button"
              className="button"
              onClick={() => void refresh()}
            >
              Refresh
            </button>
          </div>
        </form>
      )}

      {models && (
        <article className="panel runtimeStatus">
          <div className="panelHeader">
            <div>
              <span className="kicker">DEVICE PROFILE</span>
              <h2>
                {models.provider.available
                  ? `${models.provider.providerId} ready`
                  : "Local model unavailable"}
              </h2>
            </div>
            <span
              className={
                "stageTag " + (models.provider.available ? "readyTag" : "")
              }
            >
              {models.models.length
                ? `${models.models.length} model(s) installed`
                : "No model installed"}
            </span>
          </div>
          <p>
            {models.provider.detail ??
              (models.provider.available
                ? "Inference provider is available."
                : "Repository search remains available; analysis will return evidence without model-generated proposals.")}
          </p>
          <small>
            {models.hardware.architecture} · {models.hardware.logicalCores}{" "}
            logical cores · {formatGiB(models.hardware.totalMemoryBytes)} GB RAM
            · GPU is optional
          </small>
          {models.models.length > 0 && (
            <div className="modelPills">
              {models.models.map((model) => (
                <span key={model.id}>
                  {model.displayName}
                  {model.local ? " · local" : " · remote"}
                </span>
              ))}
            </div>
          )}
        </article>
      )}

      <form
        className="panel analysisForm"
        onSubmit={(event) => void analyze(event)}
      >
        <label htmlFor="technical-discussion">Technical discussion</label>
        <textarea
          id="technical-discussion"
          className="textInput discussionInput"
          value={discussion}
          onChange={(event) => setDiscussion(event.target.value)}
          maxLength={30000}
          placeholder="Describe a behavior, bug, or feature discussed by the team…"
          required
        />
        <div className="repoSelection">
          <div>
            <strong>Select local repositories</strong>
            <span>
              {repositories.length
                ? "Indexed repositories available to this agent."
                : "Index a repository with the local agent first."}
            </span>
          </div>
          {repositories.map((repo) => (
            <label className="repoCheck" key={repo.repositoryId}>
              <input
                type="checkbox"
                checked={selected.includes(repo.repositoryId)}
                onChange={(event) =>
                  setSelected((items) =>
                    event.target.checked
                      ? [...items, repo.repositoryId]
                      : items.filter((id) => id !== repo.repositoryId),
                  )
                }
              />
              <span>
                <strong>{repo.name}</strong>
                <small>
                  {repo.frameworks.join(" · ") || "Framework not detected"}
                </small>
              </span>
            </label>
          ))}
        </div>
        <div className="formRow">
          <button
            className="button primary"
            disabled={!localToken || !selected.length || busy}
          >
            {busy ? "Submitting…" : "Analyze discussion locally"}
          </button>
          {job && ["queued", "running"].includes(job.state) && (
            <button
              type="button"
              className="button"
              onClick={() => void cancel()}
            >
              Cancel
            </button>
          )}
          {job?.state === "deferred" && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void runAnalysis()}
            >
              Retry after freeing memory
            </button>
          )}
          <span className="formHint">
            No model download or code execution. Remote inference requires
            explicit local-agent configuration.
          </span>
        </div>
      </form>

      {error && (
        <div className="notice pageNotice" role="status">
          {error}
        </div>
      )}
      {job && (
        <article className="panel jobPanel">
          <div className="panelHeader">
            <div>
              <span className="kicker">ANALYSIS JOB</span>
              <h2>
                {job.state === "completed"
                  ? `${job.notes.length} engineering note(s)`
                  : `Status: ${job.state}`}
              </h2>
            </div>
            <span className="stageTag">Saved locally</span>
          </div>
          {job.error && <p>{job.error}</p>}
          {job.notes.map((note) => (
            <section className="engineeringNote" key={note.id}>
              <div className="noteMeta">
                <strong>{note.status.replaceAll("_", " ")}</strong>
                <span>
                  {note.model
                    ? `${note.model.providerId} · ${note.model.modelId} · ${note.model.durationMs} ms`
                    : "No model used"}
                </span>
              </div>
              <h3>{note.summary}</h3>
              {note.changes.length > 0 && (
                <div className="changeList">
                  <h4>Proposed changes</h4>
                  {note.changes.map((change, index) => (
                    <div
                      className="changeItem"
                      key={`${change.filePath}-${index}`}
                    >
                      <strong>
                        {change.operation} · {change.filePath}
                      </strong>
                      <p>{change.description}</p>
                      <small>
                        {change.expectedImpact} · {change.verification}
                      </small>
                    </div>
                  ))}
                </div>
              )}
              {note.evidence.length > 0 && (
                <details className="evidenceList">
                  <summary>Evidence ({note.evidence.length})</summary>
                  {note.evidence.map((item) => (
                    <div className="evidenceItem" key={item.id}>
                      <strong>
                        {item.relativePath}
                        {item.startLine ? `:${item.startLine}` : ""}
                        {item.symbolName ? ` · ${item.symbolName}` : ""}
                      </strong>
                      <small>
                        {item.confidence} · {item.relationship ?? item.kind} ·
                        snapshot {item.snapshotId.slice(0, 8)}
                      </small>
                      <p>{item.explanation}</p>
                      {item.snippet && <pre>{item.snippet}</pre>}
                    </div>
                  ))}
                </details>
              )}
              {note.unresolvedQuestions.length > 0 && (
                <div className="unresolved">
                  <strong>Needs review</strong>
                  <ul>
                    {note.unresolvedQuestions.map((question) => (
                      <li key={question}>{question}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          ))}
        </article>
      )}
    </section>
  );
}

function formatGiB(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}
