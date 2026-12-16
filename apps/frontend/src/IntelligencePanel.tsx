import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  PatchReviewPlanSchema,
  type AssistantJob,
  type AssistantRequest,
  type AssistantSingleResponse,
  type EngineeringNote,
  type IntelligenceJob,
} from "@omi/contracts";
import { NavIcon } from "./App";
import { PlanExecution } from "./PlanExecution";
import type { AnalysisSession, IntelligenceTask } from "./IntelligenceTasks";
import {
  cancelIntelligenceJob,
  cancelAssistantJob,
  getAssistantJob,
  getIntelligenceJob,
  getLocalAgentModels,
  getLocalAgentToken,
  getLocalAgentUrl,
  getLocalRepositories,
  saveLocalAgentToken,
  saveLocalAgentUrl,
  previewAssistantPatch,
  submitAssistant,
  type LocalAgentModels,
  type LocalRepository,
} from "./api";

const starters = [
  {
    label: "Investigate a bug",
    icon: "search",
    prompt:
      "Investigate this bug. Identify likely causes, supporting evidence, and how to verify a fix.",
  },
  {
    label: "Meeting to tasks",
    icon: "notes",
    prompt:
      "Extract engineering tasks from these meeting notes. Flag decisions or assumptions that still need review.",
  },
  {
    label: "Understand code",
    icon: "code",
    prompt:
      "Explain how this part of the code works. Cite the relevant files and call out gaps in the available evidence.",
  },
];

const isActive = (job: IntelligenceJob | AssistantJob) =>
  job.state === "queued" || job.state === "running";
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function IntelligencePanel({
  initialJobId,
  initialMeetingSessionId,
  sessions,
  tasks,
  onRemember,
  onSaveTask,
  onOpen,
  onRepositories,
  onTasks,
}: {
  initialJobId?: string;
  initialMeetingSessionId?: string;
  sessions: AnalysisSession[];
  tasks: IntelligenceTask[];
  onRemember: (session: AnalysisSession) => void;
  onSaveTask: (task: IntelligenceTask) => void;
  onOpen: (id?: string) => void;
  onRepositories: () => void;
  onTasks: () => void;
}) {
  const desktop = Boolean(window.omiDesktop);
  const [endpointDraft, setEndpointDraft] = useState(getLocalAgentUrl);
  const [tokenDraft, setTokenDraft] = useState(getLocalAgentToken);
  const [connectionRevision, reconnect] = useState(0);
  const [connectionError, setConnectionError] = useState<string>();
  const [models, setModels] = useState<LocalAgentModels>();
  const [connected, setConnected] = useState(false);
  const [repositories, setRepositories] = useState<LocalRepository[]>([]);
  const [selected, setSelected] = useState<string[]>(
    () =>
      sessions.find((entry) => entry.id === initialJobId)?.repositoryIds ?? [],
  );
  const [discussion, setDiscussion] = useState("");
  const [jobId, setJobId] = useState(initialJobId);
  const [job, setJob] = useState<IntelligenceJob | AssistantJob>();
  const [assistant, setAssistant] = useState(() =>
    Boolean(
      sessions.find((entry) => entry.id === initialJobId)?.assistant ||
      tasks.find((item) => item.jobId === initialJobId)?.assistant,
    ),
  );
  const [followUp, setFollowUp] = useState("");
  const [meetingSessionId, setMeetingSessionId] = useState(
    () =>
      initialMeetingSessionId ??
      sessions.find((entry) => entry.id === initialJobId)?.meetingSessionId,
  );
  const [requestRevision, refreshJob] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [jobError, setJobError] = useState<string>();
  const [showHistory, setShowHistory] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const context = useRef<HTMLDetailsElement>(null);
  const runtimeDisclosure = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (jobId) reviewHeading.current?.focus({ preventScroll: true });
    else input.current?.focus({ preventScroll: true });
  }, [jobId]);

  useEffect(() => {
    if (!desktop && !getLocalAgentToken()) return;
    let active = true;
    void getLocalAgentModels().then(
      (nextModels) => {
        if (active) setModels(nextModels);
      },
      () => {
        if (active) setModels(undefined);
      },
    );
    void getLocalRepositories().then(
      (nextRepositories) => {
        if (!active) return;
        setConnected(true);
        setRepositories(nextRepositories);
        setSelected((ids) =>
          ids.filter((id) =>
            nextRepositories.some((repo) => repo.repositoryId === id),
          ),
        );
      },
      (reason: unknown) => {
        if (active) {
          setConnected(false);
          setConnectionError(message(reason));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [desktop, connectionRevision]);

  useEffect(() => {
    if (!jobId) return;
    let active = true;
    let timer: number | undefined;
    const load = async () => {
      try {
        const next = await (assistant
          ? getAssistantJob(jobId)
          : getIntelligenceJob(jobId));
        if (!active) return;
        setJob(next);
        setJobError(undefined);
        if (isActive(next)) timer = window.setTimeout(() => void load(), 1200);
      } catch (reason) {
        if (active) setJobError(message(reason));
      }
    };
    void load();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [jobId, assistant, requestRevision, connectionRevision]);

  const remote = models?.models.some((model) => !model.local);
  const runtime = !connected
    ? "Agent disconnected"
    : remote
      ? "Remote model configured"
      : models?.provider.available && models.models.length
        ? "Local inference"
        : "Evidence only";
  const chosen = repositories.filter((repo) =>
    selected.includes(repo.repositoryId),
  );
  const canSubmit = Boolean(connected && discussion.trim() && !busy);

  function connect(event: FormEvent) {
    event.preventDefault();
    saveLocalAgentUrl(endpointDraft);
    saveLocalAgentToken(tokenDraft);
    setConnectionError(undefined);
    setModels(undefined);
    setConnected(false);
    setRepositories([]);
    setSelected([]);
    setJob(undefined);
    reconnect((revision) => revision + 1);
  }

  async function analyze(
    event?: FormEvent,
    previousJobId?: string,
    approvedPatch?: AssistantRequest["approvedPatch"],
  ) {
    event?.preventDefault();
    const prompt = approvedPatch
      ? "Apply the approved patch"
      : (previousJobId ? followUp : discussion).trim();
    if (!connected || !prompt || busy) return;
    setBusy(true);
    setError(undefined);
    setJobError(undefined);
    try {
      const repositoryIds = chosen.map((repo) => repo.repositoryId);
      const next = await submitAssistant({
        schemaVersion: "2.0",
        message: prompt,
        repositoryIds,
        previousJobId,
        meetingSessionId,
        approvedPatch,
      });
      onRemember({
        id: next.id,
        createdAt: next.createdAt,
        title: prompt.split("\n")[0].slice(0, 90),
        assistant: true,
        repositoryIds,
        meetingSessionId,
      });
      setAssistant(true);
      setJob(next);
      setJobId(next.id);
      setFollowUp("");
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!job || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await (assistant
        ? cancelAssistantJob(job.id)
        : cancelIntelligenceJob(job.id));
      refreshJob((revision) => revision + 1);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  const session = sessions.find((entry) => entry.id === jobId);
  const title = session?.title ?? "Analysis";
  const response = job?.schemaVersion === "2.0" ? job.response : undefined;
  const replies =
    response?.kind === "compound"
      ? response.replies
      : response
        ? [response]
        : [];
  const notes =
    job?.schemaVersion === "1.0"
      ? job.notes
      : replies.flatMap((reply) =>
          reply.kind === "implementation_plan" ? reply.notes : [],
        );

  return (
    <section className="intelligenceWorkspace" aria-label="Intelligence">
      <div className="intelligenceBar">
        <span>
          {jobId ? (
            <button className="intelligenceTextButton" onClick={() => onOpen()}>
              Intelligence
            </button>
          ) : (
            <strong>Intelligence</strong>
          )}{" "}
          <span className="intelligenceCrumb">
            / {jobId ? "Analysis" : "New session"}
          </span>
        </span>
        <details className="intelligenceRuntime" ref={runtimeDisclosure}>
          <summary>
            <i data-ready={Boolean(models)} />
            {runtime}
          </summary>
          <div className="intelligencePopover">
            <strong>Inference runtime</strong>
            {models && (
              <p>
                {models.provider.providerId} · {models.models.length} installed
                model(s)
              </p>
            )}
            <p>
              {models?.provider.detail ??
                (remote
                  ? "This assistant uses local inference or indexed evidence."
                  : "Analysis uses the agent’s configured model and indexed repository evidence.")}
            </p>
            {!desktop && (
              <form onSubmit={connect}>
                <label>
                  Local agent URL
                  <input
                    className="textInput"
                    value={endpointDraft}
                    onChange={(event) => setEndpointDraft(event.target.value)}
                    required
                  />
                </label>
                <label>
                  Local agent token
                  <input
                    className="textInput"
                    type="password"
                    value={tokenDraft}
                    onChange={(event) => setTokenDraft(event.target.value)}
                    autoComplete="off"
                    required
                  />
                </label>
                <button className="button primary" disabled={busy}>
                  Connect local agent
                </button>
              </form>
            )}
            <button
              className="intelligenceTextButton"
              disabled={busy}
              onClick={() => {
                setConnectionError(undefined);
                reconnect((revision) => revision + 1);
              }}
            >
              Refresh status
            </button>
          </div>
        </details>
      </div>

      {jobId ? (
        <div className="intelligenceReview">
          <header className="intelligenceReviewHeader">
            <h1 tabIndex={-1} ref={reviewHeading}>
              {title}
            </h1>
            <p role="status">
              {job
                ? {
                    queued: "Waiting to run",
                    running: "Working on your request…",
                    completed: assistant
                      ? "Response ready"
                      : "Analysis complete",
                    failed: "Analysis failed",
                    deferred: "Analysis deferred",
                    cancelled: "Analysis cancelled",
                  }[job.state]
                : jobError
                  ? "Analysis unavailable"
                  : "Loading analysis…"}
            </p>
          </header>
          {job?.error && <p className="intelligenceNotice">{job.error}</p>}
          {job?.schemaVersion === "2.0" && Boolean(job.activity?.length) && (
            <details className="planExecution" open={job.state === "running"}>
              <summary>Agent activity</summary>
              <ol className="planExecutionEvents">
                {job.activity?.map((item, index) => (
                  <li key={index}>
                    <code>{item.tool}</code>
                    <span>{item.status}</span>
                  </li>
                ))}
              </ol>
            </details>
          )}
          {job?.schemaVersion === "1.0" &&
            job.state === "completed" &&
            !notes.length && (
              <p className="intelligenceNotice">
                The analysis returned no engineering notes.
              </p>
            )}
          {replies.map(
            (reply, index) =>
              reply.kind !== "implementation_plan" && (
                <AssistantAnswer key={index} response={reply} />
              ),
          )}
          {response?.kind === "execution_required" && chosen.length === 1 && (
            <PatchReview
              repository={chosen[0]}
              busy={busy}
              onApprove={(approved) => void analyze(undefined, jobId, approved)}
            />
          )}
          {job &&
            notes.map((note) => (
              <AnalysisReview
                key={note.id}
                note={note}
                jobId={job.id}
                assistant={assistant}
                task={tasks.find((task) => task.noteId === note.id)}
                onSaveTask={onSaveTask}
                onTasks={onTasks}
              />
            ))}
          <div className="intelligenceActions">
            {job && isActive(job) && (
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => void cancel()}
              >
                Cancel analysis
              </button>
            )}
            {job?.state === "deferred" && discussion && (
              <button
                className="button secondary"
                disabled={!canSubmit}
                onClick={() => void analyze()}
              >
                Retry analysis
              </button>
            )}
            {jobError && (
              <button
                className="button secondary"
                onClick={() => refreshJob((revision) => revision + 1)}
              >
                Retry status
              </button>
            )}
          </div>
          {job?.schemaVersion === "2.0" && job.state === "completed" && (
            <form
              className="intelligenceFollowUp"
              onSubmit={(event) => void analyze(event, job.id)}
            >
              <label htmlFor="assistant-follow-up">Ask a follow-up</label>
              <textarea
                id="assistant-follow-up"
                className="textInput"
                value={followUp}
                onChange={(event) => setFollowUp(event.target.value)}
                maxLength={30000}
                rows={2}
              />
              <button
                className="button intelligenceSend"
                disabled={!connected || !followUp.trim() || busy}
              >
                Send follow-up
              </button>
            </form>
          )}
        </div>
      ) : (
        <div className="intelligenceLanding">
          <header className="intelligenceHero">
            <span className="intelligenceMark">
              <NavIcon name="sparkles" />
            </span>
            <h1>What are we working on?</h1>
            <p>
              Turn conversations and code into evidence-backed engineering work.
            </p>
          </header>
          <form
            className="intelligenceComposer"
            onSubmit={(event) => void analyze(event)}
          >
            <div className="intelligenceContext">
              {meetingSessionId && (
                <button
                  type="button"
                  className="intelligenceChip"
                  aria-label="Remove meeting context"
                  onClick={() => setMeetingSessionId(undefined)}
                >
                  <NavIcon name="calendar" /> Selected meeting{" "}
                  <NavIcon name="close" />
                </button>
              )}
              {chosen.map((repo) => (
                <button
                  className="intelligenceChip"
                  key={repo.repositoryId}
                  type="button"
                  aria-label={`Remove ${repo.name}`}
                  onClick={() =>
                    setSelected((ids) =>
                      ids.filter((id) => id !== repo.repositoryId),
                    )
                  }
                >
                  <NavIcon name="layers" />
                  {repo.name}
                  <NavIcon name="close" />
                </button>
              ))}
              <details className="intelligenceContextPicker" ref={context}>
                <summary>
                  <NavIcon name="plus" /> Add context
                </summary>
                <div className="intelligencePopover">
                  <strong>Indexed repositories</strong>
                  {repositories.length === 0 ? (
                    <>
                      <p>
                        {connected
                          ? "Index a repository to use it as context."
                          : "Connect the local agent to load indexed repositories."}
                      </p>
                      {connected && (
                        <button
                          type="button"
                          className="intelligenceTextButton"
                          onClick={onRepositories}
                        >
                          Open repositories
                        </button>
                      )}
                    </>
                  ) : (
                    repositories.map((repo) => (
                      <label
                        className="intelligenceRepoOption"
                        key={repo.repositoryId}
                      >
                        <input
                          type="checkbox"
                          checked={selected.includes(repo.repositoryId)}
                          disabled={
                            selected.length >= 20 &&
                            !selected.includes(repo.repositoryId)
                          }
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setSelected((ids) =>
                              checked
                                ? [...ids, repo.repositoryId]
                                : ids.filter((id) => id !== repo.repositoryId),
                            );
                          }}
                        />
                        <span>
                          {repo.name}
                          <small>{repo.rootPath}</small>
                        </span>
                      </label>
                    ))
                  )}
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => context.current?.removeAttribute("open")}
                  >
                    Done
                  </button>
                </div>
              </details>
            </div>
            <textarea
              ref={input}
              aria-label="Describe your engineering work"
              value={discussion}
              onChange={(event) => setDiscussion(event.target.value)}
              maxLength={30000}
              placeholder="Describe a task, investigate a bug, or ask about your code…"
              required
            />
            <div className="intelligenceComposerBar">
              <span className="intelligenceMode">
                <NavIcon name="sparkles" /> Ask Omi
              </span>
              <span>
                {remote ? "Remote inference" : "Agent-managed inference"}
              </span>
              <button
                type="submit"
                className="button intelligenceSend"
                disabled={!canSubmit}
                aria-label={busy ? "Submitting analysis" : "Run analysis"}
              >
                <NavIcon name="arrow" />
              </button>
            </div>
          </form>
          <p className="intelligenceHint">
            {remote ? (
              "This workspace uses local inference and indexed evidence."
            ) : !connected ? (
              desktop ? (
                "Refresh runtime status to connect to the desktop agent."
              ) : (
                <button
                  type="button"
                  className="intelligenceTextButton"
                  onClick={() => {
                    if (runtimeDisclosure.current) {
                      runtimeDisclosure.current.open = true;
                      runtimeDisclosure.current.querySelector("input")?.focus();
                    }
                  }}
                >
                  Connect your local agent
                </button>
              )
            ) : !chosen.length ? (
              "Add repository context for questions about your code."
            ) : (
              "Review the proposal and its evidence before saving a task."
            )}
          </p>
          <div className="intelligenceStarters" aria-label="Prompt starters">
            {starters.map((starter) => (
              <button
                className="button secondary"
                key={starter.label}
                onClick={() => {
                  const field = input.current;
                  if (!field) return;
                  setDiscussion((draft) => {
                    const combined = [starter.prompt, draft]
                      .filter(Boolean)
                      .join("\n\n");
                    return draft.includes(starter.prompt) ||
                      combined.length > 30000
                      ? draft
                      : combined;
                  });
                  field.focus();
                }}
              >
                <NavIcon name={starter.icon} />
                {starter.label}
              </button>
            ))}
          </div>
          <section
            className="intelligenceHistory"
            aria-label="Continue working"
          >
            <header>
              <h2>Continue working</h2>
              {sessions.length > 3 && (
                <button
                  className="intelligenceTextButton"
                  onClick={() => setShowHistory(!showHistory)}
                >
                  {showHistory ? "Show less" : "View all"}
                </button>
              )}
            </header>
            {sessions.length ? (
              <ul>
                {sessions
                  .slice(0, showHistory ? sessions.length : 3)
                  .map((entry) => (
                    <li key={entry.id}>
                      <button onClick={() => onOpen(entry.id)}>
                        <NavIcon name="clock" />
                        <span>
                          {entry.title}
                          <small>
                            {new Date(entry.createdAt).toLocaleDateString()}
                          </small>
                        </span>
                        <NavIcon name="arrow" />
                      </button>
                    </li>
                  ))}
              </ul>
            ) : (
              <p>Your analysis sessions will appear here.</p>
            )}
          </section>
        </div>
      )}
      {(error || jobError || connectionError) && (
        <p className="intelligenceNotice" role="alert">
          {error ?? jobError ?? connectionError}
        </p>
      )}
    </section>
  );
}

function AssistantAnswer({
  response,
}: {
  response: Exclude<AssistantSingleResponse, { kind: "implementation_plan" }>;
}) {
  if (response.kind === "execution_result")
    return (
      <article className="intelligenceAnswer">
        <h2>
          {response.passed
            ? "Isolated verification passed"
            : "Isolated verification found failures"}
        </h2>
        <p>
          Changed in the isolated workspace: {response.changed.join(", ")}. Your
          working files were preserved.
        </p>
        <ul>
          {response.tests.map((test) => (
            <li key={test.test}>
              {test.test} · {test.detail}
            </li>
          ))}
        </ul>
        <details className="intelligenceEvidence">
          <summary>Review diff</summary>
          <pre>{response.diff}</pre>
        </details>
      </article>
    );
  const excerpts =
    response.kind === "meeting_answer"
      ? response.excerpts
      : response.kind === "partial"
        ? response.meetingExcerpts
        : undefined;
  return (
    <article className="intelligenceAnswer">
      <p>{response.text}</p>
      {response.kind === "partial" && (
        <p className="intelligenceHint">{response.limitation}</p>
      )}
      {response.kind === "meeting_answer" && (
        <p className="intelligenceHint">
          Based on{" "}
          {response.source === "transcript"
            ? "the selected meeting transcript"
            : "your supplied notes"}
          .
        </p>
      )}
      {excerpts && excerpts.length > 0 && (
        <details className="intelligenceEvidence">
          <summary>Transcript excerpts ({excerpts.length})</summary>
          <ul>
            {excerpts.map((part) => (
              <li key={part.segmentId}>
                <small>
                  {Math.floor(part.startOffsetMs / 1000)}–
                  {Math.floor(part.endOffsetMs / 1000)} s
                </small>
                <p>{part.excerpt}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
      {"evidence" in response && response.evidence.length > 0 && (
        <details className="intelligenceEvidence">
          <summary>Sources ({response.evidence.length})</summary>
          <ul>
            {response.evidence.map((item) => (
              <li key={item.id}>
                <details>
                  <summary>
                    {item.relativePath}
                    {item.startLine ? `:${item.startLine}` : ""}
                  </summary>
                  <small>
                    {item.confidence} · Snapshot {item.snapshotId.slice(0, 8)}
                  </small>
                  <p>{item.explanation}</p>
                  {item.snippet && <pre>{item.snippet}</pre>}
                </details>
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

function PatchReview({
  repository,
  busy,
  onApprove,
}: {
  repository: LocalRepository;
  busy: boolean;
  onApprove: (patch: NonNullable<AssistantRequest["approvedPatch"]>) => void;
}) {
  const [raw, setRaw] = useState("");
  const [preview, setPreview] =
    useState<Awaited<ReturnType<typeof previewAssistantPatch>>>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <details className="intelligenceEvidence">
      <summary>Review a JavaScript patch for {repository.name}</summary>
      <p>
        Paste a patch review plan to inspect and test it in an isolated
        workspace.
      </p>
      <form
        className="intelligenceFollowUp"
        onSubmit={async (event) => {
          event.preventDefault();
          setChecking(true);
          setError(undefined);
          try {
            const plan = PatchReviewPlanSchema.parse(JSON.parse(raw));
            setPreview(
              await previewAssistantPatch(repository.repositoryId, plan),
            );
          } catch (reason) {
            setError(message(reason));
          } finally {
            setChecking(false);
          }
        }}
      >
        <label htmlFor="assistant-patch-plan">Patch plan JSON</label>
        <textarea
          id="assistant-patch-plan"
          className="textInput"
          rows={4}
          value={raw}
          maxLength={850000}
          disabled={checking || busy}
          onChange={(event) => {
            setRaw(event.target.value);
            setPreview(undefined);
          }}
        />
        <button
          className="button secondary"
          disabled={!raw.trim() || busy || checking}
        >
          Preview patch
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <div>
          <p>
            Base commit <code>{preview.plan.baseCommit}</code>
          </p>
          <p>Write scope · {preview.plan.writable.join(", ")}</p>
          <p>Tests · {preview.plan.tests.join(", ")}</p>
          <pre>{preview.plan.patch}</pre>
          <button
            className="button intelligenceSend"
            disabled={busy || checking}
            onClick={() =>
              onApprove({ plan: preview.plan, digest: preview.digest })
            }
          >
            Approve isolated verification
          </button>
        </div>
      )}
    </details>
  );
}

function AnalysisReview({
  note,
  jobId,
  assistant,
  task,
  onSaveTask,
  onTasks,
}: {
  note: EngineeringNote;
  jobId: string;
  assistant: boolean;
  task?: IntelligenceTask;
  onSaveTask: (task: IntelligenceTask) => void;
  onTasks: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const originalPlan = note.changes
    .map((change) => `${change.filePath} — ${change.description}`)
    .join("\n\n");
  const [draft, setDraft] = useState(() => task?.plan ?? originalPlan);
  const [saveError, setSaveError] = useState<string>();
  return (
    <article className="intelligenceNote">
      <div className="intelligenceStats">
        <div>
          <span>Proposed changes</span>
          <strong>{note.changes.length}</strong>
        </div>
        <div>
          <span>Evidence sources</span>
          <strong>{note.evidence.length}</strong>
        </div>
        <div>
          <span>Evidence assessment</span>
          <strong>{note.status.replaceAll("_", " ")}</strong>
        </div>
      </div>
      <div className="intelligenceReviewGrid">
        <div>
          <h2>Findings</h2>
          <p>{note.summary}</p>
          <h2>Implementation plan</h2>
          {editing ? (
            <textarea
              className="textInput"
              aria-label="Edit implementation plan"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={8}
              maxLength={30000}
            />
          ) : draft !== originalPlan || !note.changes.length ? (
            <p className="intelligencePlanText">
              {draft ||
                "No implementation plan was generated from the available context."}
            </p>
          ) : (
            <ol className="intelligencePlan">
              {note.changes.map((change, index) => (
                <li key={index}>
                  <strong>{change.description}</strong>
                  <small>
                    {change.filePath} · {change.verification}
                  </small>
                  {change.expectedImpact && <p>{change.expectedImpact}</p>}
                </li>
              ))}
            </ol>
          )}
        </div>
        <aside className="intelligenceEvidence">
          <h2>Evidence</h2>
          {!note.evidence.length && <p>No repository evidence was returned.</p>}
          {note.evidence.map((item) => (
            <details key={item.id}>
              <summary>
                {item.relativePath}
                {item.startLine ? `:${item.startLine}` : ""}
              </summary>
              <small>
                {item.confidence} · {item.symbolName ?? item.kind} · snapshot{" "}
                {item.snapshotId.slice(0, 8)}
              </small>
              <p>{item.explanation}</p>
              {item.snippet && <pre>{item.snippet}</pre>}
            </details>
          ))}
          {note.unresolvedQuestions.length > 0 && (
            <div className="intelligenceQuestions">
              <h3>Needs review</h3>
              <ul>
                {note.unresolvedQuestions.map((question, index) => (
                  <li key={index}>{question}</li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
      {note.changes.length > 0 && (
        <footer className="intelligenceApproval">
          <span>
            <NavIcon name="shield" /> Approval authorizes edits only in the
            reviewed isolated scope.
          </span>
          <div className="intelligenceActions">
            {editing ? (
              <>
                <button
                  className="button secondary"
                  disabled={!draft.trim()}
                  onClick={() => setEditing(false)}
                >
                  Review edited plan
                </button>
                <button
                  className="button secondary"
                  onClick={() => {
                    setDraft(
                      task?.plan ??
                        note.changes
                          .map(
                            (change) =>
                              `${change.filePath} — ${change.description}`,
                          )
                          .join("\n\n"),
                    );
                    setEditing(false);
                  }}
                >
                  Cancel edit
                </button>
              </>
            ) : (
              <button
                className="button secondary"
                onClick={() => setEditing(true)}
              >
                Edit plan
              </button>
            )}
            {task ? (
              <button className="button secondary" onClick={onTasks}>
                View saved task
              </button>
            ) : (
              <button
                className="button intelligenceSend"
                disabled={!draft.trim()}
                onClick={() => {
                  try {
                    onSaveTask({
                      jobId,
                      assistant,
                      noteId: note.id,
                      title: note.summary,
                      plan: draft.trim(),
                      savedAt: new Date().toISOString(),
                    });
                    setEditing(false);
                    setSaveError(undefined);
                  } catch (reason) {
                    setSaveError(message(reason));
                  }
                }}
              >
                Save for later
              </button>
            )}
          </div>
        </footer>
      )}
      {note.changes.some((change) => change.operation !== "investigate") && (
        <PlanExecution
          jobId={jobId}
          noteId={note.id}
          planText={draft.trim()}
          editing={editing}
          onApproved={(execution) => {
            try {
              onSaveTask({
                jobId,
                assistant,
                noteId: note.id,
                title: note.summary,
                plan: draft.trim(),
                executionId: execution.id,
                savedAt: new Date().toISOString(),
              });
            } catch (reason) {
              setSaveError(message(reason));
            }
          }}
        />
      )}
      {saveError && <p role="alert">{saveError}</p>}
    </article>
  );
}
