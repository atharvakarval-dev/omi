import { useEffect, useState } from "react";
import type { EngineeringNotesPage } from "@omi/contracts";
import { listEngineeringNotes } from "./api";
import { EngineeringNoteDetail } from "./EngineeringNoteDetail";

export function EngineeringNotes({ onAnalyze }: { onAnalyze: () => void }) {
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<EngineeringNotesPage>();
  const [selectedId, setSelectedId] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let current = true;
    setError(undefined);
    setPage(undefined);
    void listEngineeringNotes(offset).then(
      (result) => {
        if (!current) return;
        setPage(result);
        setSelectedId(result.notes[0]?.id);
      },
      (reason: unknown) => {
        if (current)
          setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [offset, revision]);
  const selected = page?.notes.find((note) => note.id === selectedId);

  return (
    <section className="page">
      <div className="pageHeader">
        <div>
          <h1>Engineering memory</h1>
          <p>
            Review saved requirements, proposed changes, and source evidence.
          </p>
        </div>
        <button className="button secondary" onClick={onAnalyze}>
          Analyze a discussion
        </button>
      </div>
      {error && (
        <div className="panel" role="status">
          <p>{error}</p>
          <button
            className="button secondary"
            onClick={() => setRevision((n) => n + 1)}
          >
            Retry
          </button>
        </div>
      )}
      {!page && !error && <p role="status">Loading local notes…</p>}
      {page?.notes.length === 0 && (
        <div className="panel">No saved notes on this page.</div>
      )}
      {page && (offset > 0 || page.nextOffset !== null) && (
        <div className="notesPagination" aria-label="Notes pages">
          <button
            className="button secondary"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - 20))}
          >
            Previous
          </button>
          <button
            className="button secondary"
            disabled={page.nextOffset === null}
            onClick={() => setOffset(page.nextOffset ?? offset)}
          >
            Next
          </button>
        </div>
      )}
      {selected && (
        <div className="notesLayout">
          <ul className="notesList" aria-label="Saved notes">
            {page?.notes.map((note) => (
              <li key={note.id}>
                <button
                  onClick={() => setSelectedId(note.id)}
                  aria-pressed={note.id === selectedId}
                >
                  <span>{note.summary}</span>
                  <small>{new Date(note.createdAt).toLocaleDateString()}</small>
                </button>
              </li>
            ))}
          </ul>
          <EngineeringNoteDetail note={selected} />
        </div>
      )}
    </section>
  );
}
