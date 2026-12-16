export interface AnalysisSession {
  id: string;
  title: string;
  createdAt: string;
  assistant?: boolean;
  repositoryIds?: string[];
  meetingSessionId?: string;
}

export interface IntelligenceTask {
  jobId: string;
  noteId: string;
  title: string;
  plan: string;
  savedAt: string;
  executionId?: string;
  assistant?: boolean;
}

export function readWorkspaceItems<T>(storage: Storage, key: string): T[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export function IntelligenceTasks({
  tasks,
  onAnalyze,
  onOpen,
}: {
  tasks: IntelligenceTask[];
  onAnalyze: () => void;
  onOpen: (id: string) => void;
}) {
  return (
    <section className="page">
      <div className="pageHeader">
        <div>
          <h1>Tasks</h1>
          <p>
            Plans saved for later and implementations approved in Intelligence.
          </p>
        </div>
        <button className="button primary" onClick={onAnalyze}>
          New session
        </button>
      </div>
      {tasks.length === 0 ? (
        <p className="panel">
          Saved plans and approved implementations will appear here.
        </p>
      ) : (
        <ul className="intelligenceTasks">
          {tasks.map((task) => (
            <li className="panel" key={task.noteId}>
              <h2>{task.title}</h2>
              <p>{task.plan}</p>
              <div className="intelligenceActions">
                <small>
                  {task.executionId ? "Execution approved" : "Saved"}{" "}
                  {new Date(task.savedAt).toLocaleDateString()}
                </small>
                <button
                  className="button secondary"
                  onClick={() => onOpen(task.jobId)}
                >
                  View analysis
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
