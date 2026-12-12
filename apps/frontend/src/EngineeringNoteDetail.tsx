import type { EngineeringNote } from "@omi/contracts";

export function EngineeringNoteDetail({ note }: { note: EngineeringNote }) {
  return (
    <section className="engineeringNote">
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
            <div className="changeItem" key={`${change.filePath}-${index}`}>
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
                {item.confidence} · {item.relationship ?? item.kind} · snapshot{" "}
                {item.snapshotId.slice(0, 8)}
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
  );
}
