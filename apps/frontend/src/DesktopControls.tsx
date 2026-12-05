import { useEffect, useState } from "react";
import type { SessionTimelineEvent } from "@omi/contracts";

type DesktopSession = {
  readonly id: string;
  readonly title: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly status: "recording" | "stopped" | "interrupted";
};
type DesktopSource = {
  readonly id: string;
  readonly name: string;
  readonly kind: "screen" | "window";
};

export function DesktopControls() {
  const desktop = window.omiDesktop;
  const [title, setTitle] = useState("Engineering session");
  const [session, setSession] = useState<DesktopSession | null>(null);
  const [events, setEvents] = useState<readonly SessionTimelineEvent[]>([]);
  const [sources, setSources] = useState<readonly DesktopSource[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [agentState, setAgentState] = useState("starting");
  const [modelLabel, setModelLabel] = useState("Checking local model…");
  const [ramLabel, setRamLabel] = useState("");
  const [diskBytes, setDiskBytes] = useState(0);
  const [error, setError] = useState<string>();
  const refresh = async () => {
    if (!desktop) return;
    try {
      const status = await desktop.getStatus();
      setAgentState(status.agent.state);
      setSession(status.session);
      setModelLabel(
        status.models?.models.length
          ? `${status.models.models.length} installed model(s) · ${status.models.provider.available ? "provider ready" : "provider unavailable"}`
          : "No model available; evidence search still works",
      );
      setRamLabel(
        `${status.hardware.logicalCores} CPU threads · ${(status.hardware.totalMemoryBytes / 1024 ** 3).toFixed(1)} GB RAM`,
      );
      if (status.session)
        setEvents(await desktop.getTimeline(status.session.id));
      setDiskBytes((await desktop.getDiskUsage()).bytes);
      setError(undefined);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not read desktop status.",
      );
    }
  };
  useEffect(() => {
    if (!desktop) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, []);
  if (!desktop) return null;
  const begin = async () => {
    try {
      setSession(await desktop.startSession(title));
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start session.");
    }
  };
  const stop = async () => {
    try {
      await desktop.stopSession();
      setSources([]);
      setSourceId("");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not stop session.");
    }
  };
  const listSources = async () => {
    try {
      const options = await desktop.getCaptureSources();
      setSources(options);
      setSourceId(options[0]?.id ?? "");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not list capture sources.",
      );
    }
  };
  const capture = async () => {
    if (!sourceId) return;
    try {
      const event = await desktop.captureScreenshot(sourceId);
      if (event) setEvents(await desktop.getTimeline(event.sessionId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Screenshot capture failed.");
    }
  };
  return (
    <section className="panel desktopPanel">
      <div className="panelHeader">
        <div>
          <span className="kicker">OMI DESKTOP</span>
          <h2>{session ? "Session in progress" : "Meeting session"}</h2>
        </div>
        <span className="stageTag readyTag">Agent {agentState}</span>
      </div>
      <p>
        Manual screenshot capture is available after you start a session. Audio
        and continuous screen monitoring remain off.
      </p>
      {!session ? (
        <div className="formRow">
          <input
            className="textInput"
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="Session title"
          />
          <button
            className="button primary"
            disabled={!title.trim()}
            onClick={() => void begin()}
          >
            Start session
          </button>
        </div>
      ) : (
        <>
          <div className="captureControls">
            <button className="button" onClick={() => void listSources()}>
              Choose screen or window
            </button>
            {sources.length > 0 && (
              <>
                <select
                  className="textInput"
                  value={sourceId}
                  onChange={(e) => setSourceId(e.target.value)}
                  aria-label="Capture source"
                >
                  {sources.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.kind}: {item.name}
                    </option>
                  ))}
                </select>
                <button
                  className="button primary"
                  onClick={() => void capture()}
                >
                  Capture once
                </button>
              </>
            )}
            <button className="button" onClick={() => void stop()}>
              Stop session
            </button>
          </div>
          <div className="timelineList">
            {events.map((event) => (
              <article className="timelineEvent" key={event.id}>
                <strong>{event.type.replaceAll(".", " ")}</strong>
                <small>
                  {new Date(event.occurredAt).toLocaleTimeString()} ·{" "}
                  {event.sessionOffsetMs} ms
                </small>
                {event.artifactId && (
                  <span>
                    Local screenshot · artifact {event.artifactId.slice(0, 8)}
                  </span>
                )}
              </article>
            ))}
          </div>
        </>
      )}
      <div className="desktopStatus">
        {modelLabel} · {ramLabel} · {(diskBytes / 1024 ** 2).toFixed(1)} MB
        local artifacts
      </div>
      {error && (
        <div className="notice" role="status">
          {error}
        </div>
      )}
    </section>
  );
}
