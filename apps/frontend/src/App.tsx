import { Children, Suspense, lazy, useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type { Readiness } from "@omi/contracts";
import { DesktopControls } from "./DesktopControls";

const IntelligencePanel = lazy(() =>
  import("./IntelligencePanel").then((module) => ({
    default: module.IntelligencePanel,
  })),
);
import {
  createMeeting,
  getInstallationToken,
  getReadiness,
  listMeetings,
  listRepositories,
  saveInstallationToken,
  stopMeeting,
  type Meeting,
  type Repository,
} from "./api";

const navItems = [
  { label: "Overview", icon: "O" },
  { label: "Meetings", icon: "M" },
  { label: "Repositories", icon: "R" },
  { label: "Search", icon: "S" },
  { label: "Intelligence", icon: "I" },
];

export function App() {
  const desktopMode = Boolean(window.omiDesktop);
  const [readiness, setReadiness] = useState<Readiness>();
  const [error, setError] = useState<string>();
  const [activeNav, setActiveNav] = useState("Overview");
  const [token, setToken] = useState(getInstallationToken);
  const [tokenDraft, setTokenDraft] = useState(token);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    if (desktopMode) return;
    try {
      setReadiness(await getReadiness());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to reach the Omi API.",
      );
    }
  };
  const refreshWorkspace = async () => {
    if (desktopMode) return;
    if (!token) {
      setMeetings([]);
      setRepositories([]);
      return;
    }
    try {
      const [nextMeetings, nextRepositories] = await Promise.all([
        listMeetings(),
        listRepositories(),
      ]);
      setMeetings(nextMeetings);
      setRepositories(nextRepositories);
      setError(undefined);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load workspace data.",
      );
    }
  };

  useEffect(() => {
    if (desktopMode) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => window.clearInterval(timer);
  }, [desktopMode]);
  useEffect(() => {
    void refreshWorkspace();
  }, [token]);

  const connect = (event: FormEvent) => {
    event.preventDefault();
    saveInstallationToken(tokenDraft);
    setToken(tokenDraft.trim());
    setError(undefined);
  };
  const startMeeting = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      const meeting = await createMeeting(title.trim());
      setMeetings((current) => [meeting, ...current]);
      setTitle("");
      setActiveNav("Meetings");
      setError(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start meeting.");
    } finally {
      setBusy(false);
    }
  };
  const finishMeeting = async (id: string) => {
    setBusy(true);
    try {
      const stopped = await stopMeeting(id);
      setMeetings((current) =>
        current.map((meeting) => (meeting.id === id ? stopped : meeting)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not stop meeting.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="shell">
      <aside className="rail" aria-label="Primary navigation">
        <div className="brand" aria-label="Omi">
          o
        </div>
        <div className="navGroup">
          {navItems.map((item) => (
            <button
              key={item.label}
              className={
                "navButton " + (activeNav === item.label ? "selected" : "")
              }
              onClick={() => setActiveNav(item.label)}
              aria-label={item.label}
              title={item.label}
            >
              <span aria-hidden="true">{item.icon}</span>
            </button>
          ))}
        </div>
        <div className="railBottom">
          <button
            className={
              "navButton " + (activeNav === "Settings" ? "selected" : "")
            }
            aria-label="Settings"
            title="Settings"
            onClick={() => setActiveNav("Settings")}
          ></button>
          <div
            className="avatar"
            aria-label={token ? "Installation connected" : "Not connected"}
          >
            {token ? "O" : "?"}
          </div>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="brandTitle">Engineering memory</div>
          <div className="topbarRight">
            <span
              className={
                "apiState " +
                (readiness?.status === "ok" ? "good" : error ? "bad" : "")
              }
            >
              <i />
              {desktopMode
                ? "Local desktop mode"
                : readiness?.status === "ok"
                  ? "API connected"
                  : error
                    ? "Needs attention"
                    : "Connecting"}
            </span>
            <button
              className="topIcon"
              aria-label="Settings"
              title="Settings"
              onClick={() => setActiveNav("Settings")}
            ></button>
          </div>
        </header>
        <div className="content">
          {activeNav === "Overview" && (
            <>
              <DesktopControls />
              <section className="welcome">
                <div className="kicker">LOCAL FIRST ENGINEERING MEMORY</div>
                <h1>
                  Keep the decisions
                  <br />
                  close to the code.
                </h1>
                <p>
                  Meeting context, repository evidence, and implementation plans
                  in one place.
                </p>
                <div className="welcomeActions">
                  <button
                    className="button primary"
                    onClick={() => setActiveNav("Meetings")}
                  >
                    Open meetings
                  </button>
                  <button
                    className="button"
                    onClick={() => setActiveNav("Repositories")}
                  >
                    Browse repositories
                  </button>
                </div>
              </section>
              {!desktopMode && !token && (
                <ConnectCard
                  tokenDraft={tokenDraft}
                  setTokenDraft={setTokenDraft}
                  connect={connect}
                />
              )}
              <section className="grid">
                <article className="panel focusPanel">
                  <div className="panelHeader">
                    <div>
                      <span className="kicker">YOUR WORKSPACE</span>
                      <h2>Repositories</h2>
                    </div>
                    <span className="panelIcon"></span>
                  </div>
                  <p className="panelText">
                    Source files remain on this machine. Omi stores repository
                    metadata and links your editor context to meeting notes.
                  </p>
                  <DataList
                    empty={
                      desktopMode
                        ? "Index a repository from the Omi VS Code extension to see local evidence."
                        : "No repository connected yet"
                    }
                  >
                    {repositories.slice(0, 5).map((repo) => (
                      <div className="dataRow" key={repo.id}>
                        <span className="repoGlyph">R</span>
                        <div>
                          <strong>{repo.name}</strong>
                          <span>
                            {repo.defaultBranch || "Branch not detected"}
                          </span>
                        </div>
                      </div>
                    ))}
                  </DataList>
                  <button
                    className="textButton"
                    onClick={() => setActiveNav("Repositories")}
                  >
                    View repositories{" "}
                  </button>
                </article>
                <article className="panel statusPanel">
                  <div className="panelHeader">
                    <div>
                      <span className="kicker">SYSTEM STATUS</span>
                      <h2>Services</h2>
                    </div>
                    <button className="refresh" onClick={() => void refresh()}>
                      Refresh
                    </button>
                  </div>
                  <div className="serviceList">
                    {desktopMode ? (
                      <>
                        <Service
                          label="Desktop agent"
                          state="available"
                          detail="Local process and SQLite session store"
                        />
                        <Service
                          label="Repository intelligence"
                          state="available"
                          detail="Indexed and searched on this machine"
                        />
                        <Service
                          label="Local inference"
                          state="later"
                          detail="Model status appears in the session panel"
                        />
                      </>
                    ) : (
                      <>
                        <Service
                          label="Frontend"
                          state="available"
                          detail="React web app"
                        />
                        <Service
                          label="Database"
                          state={
                            readiness?.dependencies.database === "ok"
                              ? "ready"
                              : readiness
                                ? "waiting"
                                : "starting"
                          }
                          detail={
                            readiness?.dependencies.database === "ok"
                              ? "PostgreSQL ready"
                              : "Waiting for PostgreSQL"
                          }
                        />
                        <Service
                          label="Queue"
                          state={
                            readiness?.dependencies.queue === "ok"
                              ? "ready"
                              : readiness
                                ? "waiting"
                                : "starting"
                          }
                          detail={
                            readiness?.dependencies.queue === "ok"
                              ? "Redis ready"
                              : "Waiting for Redis"
                          }
                        />
                        <Service
                          label="AI providers"
                          state="later"
                          detail="No provider configured"
                        />
                      </>
                    )}
                  </div>
                </article>
                <article className="panel widePanel">
                  <div className="panelHeader">
                    <div>
                      <span className="kicker">RECENT MEETINGS</span>
                      <h2>Conversations tied to code</h2>
                    </div>
                    <button
                      className="textButton"
                      onClick={() => setActiveNav("Meetings")}
                    >
                      All meetings{" "}
                    </button>
                  </div>
                  <MeetingList
                    meetings={meetings.slice(0, 3)}
                    stop={finishMeeting}
                    busy={busy}
                  />
                </article>
              </section>
            </>
          )}

          {activeNav === "Meetings" && (
            <section className="page">
              <div className="pageHeader">
                <div>
                  <span className="kicker">WORKSPACE</span>
                  <h1>Meetings</h1>
                  <p>
                    Create a session, then start editor context capture from VS
                    Code.
                  </p>
                </div>
              </div>
              {!token && (
                <ConnectCard
                  tokenDraft={tokenDraft}
                  setTokenDraft={setTokenDraft}
                  connect={connect}
                />
              )}
              <form className="panel createForm" onSubmit={startMeeting}>
                <label htmlFor="meeting-title">Start a meeting context</label>
                <div className="formRow">
                  <input
                    id="meeting-title"
                    className="textInput"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="e.g. Checkout flow planning"
                    maxLength={240}
                    required
                  />
                  <button className="button primary" disabled={!token || busy}>
                    Start meeting
                  </button>
                </div>
                <span className="formHint">
                  This creates a notes session. Microphone and screen capture
                  are not enabled in this build.
                </span>
              </form>
              <article className="panel listPanel">
                <div className="panelHeader">
                  <div>
                    <span className="kicker">SESSION HISTORY</span>
                    <h2>
                      {meetings.length}{" "}
                      {meetings.length === 1 ? "meeting" : "meetings"}
                    </h2>
                  </div>
                  <button
                    className="refresh"
                    onClick={() => void refreshWorkspace()}
                  >
                    Refresh
                  </button>
                </div>
                <MeetingList
                  meetings={meetings}
                  stop={finishMeeting}
                  busy={busy}
                />
              </article>
            </section>
          )}

          {activeNav === "Repositories" && (
            <section className="page">
              <div className="pageHeader">
                <div>
                  <span className="kicker">LOCAL INDEXING</span>
                  <h1>Repositories</h1>
                  <p>
                    Build a local path and hash inventory, then register
                    repository metadata with this workspace.
                  </p>
                </div>
              </div>
              {!token && (
                <ConnectCard
                  tokenDraft={tokenDraft}
                  setTokenDraft={setTokenDraft}
                  connect={connect}
                />
              )}
              <article className="panel guidePanel">
                <div className="panelHeader">
                  <div>
                    <span className="kicker">CONNECT A LOCAL CODEBASE</span>
                    <h2>Use the local agent or VS Code</h2>
                  </div>
                  <span className="stageTag">Source stays local</span>
                </div>
                <ol>
                  <li>Open the repository in VS Code.</li>
                  <li>
                    Run Omi: Configure Connection and enter the one-time
                    installation token.
                  </li>
                  <li>Run Omi: Index and Connect Repository.</li>
                </ol>
                <p>
                  The local index records relative paths, hashes, and sizes in
                  the repository .omi folder. File contents are not sent to Omi.
                </p>
              </article>
              <article className="panel listPanel">
                <div className="panelHeader">
                  <div>
                    <span className="kicker">CONNECTED</span>
                    <h2>
                      {repositories.length}{" "}
                      {repositories.length === 1
                        ? "repository"
                        : "repositories"}
                    </h2>
                  </div>
                  <button
                    className="refresh"
                    onClick={() => void refreshWorkspace()}
                  >
                    Refresh
                  </button>
                </div>
                <DataList empty="Connect a repository from VS Code to see it here.">
                  {repositories.map((repo) => (
                    <div className="dataRow" key={repo.id}>
                      <span className="repoGlyph">R</span>
                      <div>
                        <strong>{repo.name}</strong>
                        <span>
                          {repo.defaultBranch || "Branch not detected"}
                          {repo.remoteUrl ? "  " + repo.remoteUrl : ""}
                        </span>
                      </div>
                    </div>
                  ))}
                </DataList>
              </article>
            </section>
          )}

          {activeNav === "Settings" && (
            <section className="page">
              <div className="pageHeader">
                <div>
                  <span className="kicker">LOCAL CONFIGURATION</span>
                  <h1>Settings</h1>
                  <p>
                    The token is held only in this browser tab and cleared when
                    the tab closes.
                  </p>
                </div>
              </div>
              <ConnectCard
                tokenDraft={tokenDraft}
                setTokenDraft={setTokenDraft}
                connect={connect}
                connected={Boolean(token)}
                onDisconnect={() => {
                  saveInstallationToken("");
                  setToken("");
                  setTokenDraft("");
                }}
              />
            </section>
          )}

          {activeNav === "Search" && (
            <section className="page">
              <div className="pageHeader">
                <div>
                  <span className="kicker">ENGINEERING MEMORY</span>
                  <h1>Search</h1>
                  <p>
                    Search becomes available when meeting transcripts and
                    repository evidence indexing are connected.
                  </p>
                </div>
              </div>
              <article className="panel guidePanel">
                <span className="stageTag">Planned</span>
                <h2>Search across conversations and code</h2>
                <p>
                  The shared contracts and storage boundaries are in place.
                  Transcript, screenshot, and semantic retrieval workers are the
                  next product phase.
                </p>
              </article>
            </section>
          )}

          {activeNav === "Intelligence" && (
            <Suspense
              fallback={
                <div className="panel">Loading local intelligence…</div>
              }
            >
              <IntelligencePanel />
            </Suspense>
          )}

          {error && (
            <div className="notice pageNotice" role="status">
              {error}
            </div>
          )}
          <footer>
            Omi keeps source content local by default. Screen capture requires
            an explicit confirmation for each screenshot.
          </footer>
        </div>
      </main>
    </div>
  );
}

function ConnectCard({
  tokenDraft,
  setTokenDraft,
  connect,
  connected = false,
  onDisconnect,
}: {
  tokenDraft: string;
  setTokenDraft: (value: string) => void;
  connect: (event: FormEvent) => void;
  connected?: boolean;
  onDisconnect?: () => void;
}) {
  return (
    <form className="panel connectCard" onSubmit={connect}>
      <div>
        <span className="kicker">INSTALLATION ACCESS</span>
        <h2>
          {connected ? "Connected to your workspace" : "Connect this browser"}
        </h2>
        <p>
          Paste the one-time installation token. It stays in this tab and is
          sent only to your local Omi API.
        </p>
      </div>
      <div className="formRow">
        <input
          className="textInput"
          type="password"
          autoComplete="off"
          value={tokenDraft}
          onChange={(event) => setTokenDraft(event.target.value)}
          placeholder="Installation token"
          aria-label="Installation token"
        />
        <button className="button primary">
          {connected ? "Update token" : "Connect"}
        </button>
        {connected && (
          <button type="button" className="button" onClick={onDisconnect}>
            Disconnect
          </button>
        )}
      </div>
    </form>
  );
}

function DataList({ children, empty }: { children: ReactNode; empty: string }) {
  return (
    <div className="dataList">
      {Children.count(children) ? (
        children
      ) : (
        <div className="listEmpty">{empty}</div>
      )}
    </div>
  );
}

function MeetingList({
  meetings,
  stop,
  busy,
}: {
  meetings: Meeting[];
  stop: (id: string) => void;
  busy: boolean;
}) {
  if (!meetings.length)
    return (
      <div className="listEmpty">
        No meetings yet. Start a session to attach VS Code context.
      </div>
    );
  return (
    <div className="dataList">
      {meetings.map((meeting) => (
        <div className="dataRow meetingRow" key={meeting.id}>
          <span className="meetingGlyph">M</span>
          <div>
            <strong>{meeting.title}</strong>
            <span>
              {new Date(meeting.startedAt).toLocaleString()} {meeting.status}
            </span>
          </div>
          {meeting.status === "capturing" && (
            <button
              className="textButton"
              disabled={busy}
              onClick={() => void stop(meeting.id)}
            >
              Stop
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function Service({
  label,
  state,
  detail,
}: {
  label: string;
  state: "available" | "ready" | "waiting" | "starting" | "later";
  detail: string;
}) {
  const shown =
    state === "ready" || state === "available"
      ? "Ready"
      : state === "later"
        ? "Not configured"
        : state === "waiting"
          ? "Unavailable"
          : "Checking";
  return (
    <div className="service">
      <span className={"serviceDot " + state} />
      <div className="serviceText">
        <strong>{label}</strong>
        <span>{detail}</span>
      </div>
      <span className={"serviceState " + state}>{shown}</span>
    </div>
  );
}
