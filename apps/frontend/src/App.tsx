import {
  Children,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useState,
} from "react";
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
  type LocalRepository,
  type Repository,
} from "./api";

const navItems = [
  { label: "Overview", icon: "home" },
  { label: "Meetings", icon: "calendar" },
  { label: "Repositories", icon: "layers" },
  { label: "Intelligence", icon: "sparkles" },
  { label: "Settings", icon: "settings" },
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
  const [localRepositories, setLocalRepositories] = useState<LocalRepository[]>(
    [],
  );
  const [repositoryBusy, setRepositoryBusy] = useState(false);
  const [repositoryMessage, setRepositoryMessage] = useState<string>();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [startDesktopSession, setStartDesktopSession] = useState<
    (() => void) | undefined
  >();
  const [desktopSummary, setDesktopSummary] = useState<{
    modelCount: number;
    memoryGb: string;
    cpuThreads: number;
  }>();
  const registerDesktopStart = useCallback(
    (action: (() => void) | undefined) => {
      setStartDesktopSession(() => action);
    },
    [],
  );

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setActiveNav("Search");
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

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
    if (desktopMode) {
      try {
        setLocalRepositories(
          (await window.omiDesktop?.getLocalRepositories()) ?? [],
        );
        setError(undefined);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not load local project folders.",
        );
      }
      return;
    }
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
  const addLocalRepository = async () => {
    if (!window.omiDesktop || repositoryBusy) return;
    setRepositoryBusy(true);
    setRepositoryMessage(undefined);
    setError(undefined);
    try {
      const repository = await window.omiDesktop.addRepository();
      if (!repository) return;
      setRepositoryMessage(
        repository.name +
          " indexed · " +
          (repository.stats?.fileCount ?? 0) +
          " files · code stays on this device.",
      );
      setLocalRepositories(await window.omiDesktop.getLocalRepositories());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not connect this folder.",
      );
    } finally {
      setRepositoryBusy(false);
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
        <div className="brandRow">
          <div className="brand" aria-hidden="true">
            <span />
          </div>
          <strong>Omi</strong>
          <span className="brandChevron" aria-hidden="true">
            ⌄
          </span>
        </div>
        <div className="navGroup">
          {navItems.map((item) => (
            <button
              key={item.label}
              className={
                "navButton " + (activeNav === item.label ? "selected" : "")
              }
              onClick={() => setActiveNav(item.label)}
              title={item.label}
            >
              <NavIcon name={item.icon} />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
        <div className="railBottom">
          <div className="deviceState">
            <i />
            <div>
              <strong>
                {desktopMode
                  ? "Local device online"
                  : token
                    ? "Workspace connected"
                    : "Workspace not connected"}
              </strong>
              <span>
                {desktopMode
                  ? "Omi desktop agent · v0.6.0"
                  : "Omi engineering memory"}
              </span>
            </div>
            <span
              className="deviceInfo"
              title="Repository content stays on this device"
            >
              ⓘ
            </span>
          </div>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="breadcrumb">
            <span>Workspace</span>
            <b>/</b>
            <strong>{activeNav === "Overview" ? "Overview" : activeNav}</strong>
          </div>
          <div className="topbarRight">
            <button
              className="searchTrigger"
              onClick={() => setActiveNav("Search")}
            >
              <NavIcon name="search" />
              <span>Search...</span>
              <kbd>Ctrl K</kbd>
            </button>
            <span className="privacyState">
              <NavIcon name="shield" />
              <span>Privacy: Local only</span>
              <b>⌄</b>
            </span>
          </div>
        </header>
        <div className="content">
          {activeNav === "Overview" && (
            <>
              <section className="overviewHeading">
                <div>
                  <h1>Overview</h1>
                  <p>
                    Capture discussions, code context and decisions from your
                    engineering meetings.
                  </p>
                </div>
                <button
                  className="button primary startSessionButton"
                  disabled={desktopMode && !startDesktopSession}
                  onClick={() =>
                    desktopMode
                      ? startDesktopSession?.()
                      : setActiveNav("Meetings")
                  }
                >
                  <NavIcon name="play" />
                  {desktopMode && !startDesktopSession
                    ? "Session in progress"
                    : "Start session"}
                </button>
              </section>
              {desktopMode ? (
                <DesktopControls
                  onStartReady={registerDesktopStart}
                  onStatusReady={setDesktopSummary}
                />
              ) : (
                <form className="panel overviewSession" onSubmit={startMeeting}>
                  <div className="overviewSessionTitle">
                    <strong>Start a meeting session</strong>
                    <span>
                      Record audio and optional screen activity. All processing
                      and storage stay on this device.
                    </span>
                  </div>
                  <div className="overviewSessionControls">
                    <input
                      className="textInput"
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      placeholder="Engineering session"
                      aria-label="Meeting title"
                      maxLength={240}
                    />
                    <div className="capturePill">
                      <NavIcon name="mic" />
                      <span>Microphone</span>
                      <i>Off</i>
                    </div>
                    <div className="capturePill">
                      <NavIcon name="volume" />
                      <span>System audio</span>
                      <i>Off</i>
                    </div>
                    <div className="capturePill">
                      <NavIcon name="monitor" />
                      <span>Screen capture</span>
                      <i>Off</i>
                    </div>
                  </div>
                  <div className="localProcessing">
                    <span>
                      <NavIcon name="laptop" />
                      Local processing
                    </span>
                    <p>
                      Audio, transcription, OCR and analysis run on this device.
                    </p>
                  </div>
                </form>
              )}
              {!desktopMode && !token && (
                <ConnectCard
                  tokenDraft={tokenDraft}
                  setTokenDraft={setTokenDraft}
                  connect={connect}
                />
              )}
              <section className="overviewLower">
                <article className="panel overviewMeetings">
                  <div className="overviewSectionHeader">
                    <h2>Recent meetings</h2>
                    <button
                      className="textButton"
                      onClick={() => setActiveNav("Meetings")}
                    >
                      View all <span aria-hidden="true">→</span>
                    </button>
                  </div>
                  <MeetingTable
                    meetings={meetings.slice(0, 5)}
                    onEmptyAction={() =>
                      desktopMode
                        ? startDesktopSession?.()
                        : setActiveNav("Meetings")
                    }
                  />
                </article>
                <article className="panel overviewRepositories">
                  <div className="panelHeader">
                    <NavIcon name="layers" />
                    <div>
                      <h2>Connected repositories</h2>
                      <p>
                        Link your code repositories to enable code-aware meeting
                        analysis.
                      </p>
                    </div>
                  </div>
                  {repositories.length ? (
                    <DataList empty="">
                      <>
                        {repositories.slice(0, 3).map((repo) => (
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
                      </>
                    </DataList>
                  ) : (
                    <div className="overviewRepoEmpty">
                      <div className="codeGlyph">
                        <NavIcon name="code" />
                      </div>
                      <strong>No repositories connected</strong>
                      <span>
                        Index a repository from your IDE or add one manually.
                      </span>
                      <button
                        className="button outlineAccent"
                        onClick={() => setActiveNav("Repositories")}
                      >
                        <NavIcon name="plus" />
                        Add repository
                      </button>
                    </div>
                  )}
                </article>
                <article className="panel overviewReadiness">
                  <div className="panelHeader">
                    <NavIcon name="settings" />
                    <div>
                      <h2>System readiness</h2>
                      <p>
                        Local services and resources for capture and analysis.
                      </p>
                    </div>
                  </div>
                  <div className="serviceList">
                    {desktopMode ? (
                      <>
                        <Service
                          label="Local agent"
                          state="available"
                          detail="Capture, processing and session store"
                        />
                        <Service
                          label="Repository engine"
                          state="available"
                          detail="Indexing, search and dependency analysis"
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
                      </>
                    )}
                    {desktopMode && (
                      <>
                        <div className="resourceRow">
                          <NavIcon name="cube" />
                          <span>Installed models</span>
                          <b>
                            {desktopSummary
                              ? `${desktopSummary.modelCount} models`
                              : "Checking"}
                          </b>
                        </div>
                        <div className="resourceRow">
                          <NavIcon name="cpu" />
                          <span>Memory (RAM)</span>
                          <b>
                            {desktopSummary
                              ? `${desktopSummary.memoryGb} GB`
                              : "Checking"}
                          </b>
                        </div>
                        <div className="resourceRow">
                          <NavIcon name="cpu" />
                          <span>CPU threads</span>
                          <b>
                            {desktopSummary
                              ? `${desktopSummary.cpuThreads} threads`
                              : "Checking"}
                          </b>
                        </div>
                      </>
                    )}
                  </div>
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
              <div className="pageHeader repositoryPageHeader">
                <div>
                  <span className="kicker">LOCAL INDEXING</span>
                  <h1>Repositories</h1>
                  <p>
                    {desktopMode
                      ? "Choose a project folder. Omi indexes supported source files on this device."
                      : "Build a local path and hash inventory, then register repository metadata with this workspace."}
                  </p>
                </div>
                {desktopMode && (
                  <button
                    className="button primary"
                    onClick={() => void addLocalRepository()}
                    disabled={repositoryBusy}
                  >
                    {repositoryBusy ? "Indexing folder…" : "Add project folder"}
                  </button>
                )}
              </div>
              {!token && !desktopMode && (
                <ConnectCard
                  tokenDraft={tokenDraft}
                  setTokenDraft={setTokenDraft}
                  connect={connect}
                />
              )}
              {!desktopMode && (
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
                    the repository .omi folder. File contents are not sent to
                    Omi.
                  </p>
                </article>
              )}
              {desktopMode && (
                <article className="panel guidePanel localFolderGuide">
                  <div className="panelHeader">
                    <div>
                      <span className="kicker">HOW IT WORKS</span>
                      <h2>Pick the folder you work in</h2>
                    </div>
                    <span className="stageTag">Local only</span>
                  </div>
                  <p>
                    Choose your repository root, such as the folder containing
                    package.json, pyproject.toml, or .git. Omi skips
                    dependencies, generated files, secrets and unsupported
                    files. You can add more than one project folder.
                  </p>
                </article>
              )}
              {repositoryMessage && desktopMode && (
                <div className="notice pageNotice" role="status">
                  {repositoryMessage}
                </div>
              )}
              <article className="panel listPanel">
                <div className="panelHeader">
                  <div>
                    <span className="kicker">CONNECTED</span>
                    <h2>
                      {desktopMode
                        ? localRepositories.length
                        : repositories.length}{" "}
                      {(desktopMode
                        ? localRepositories.length
                        : repositories.length) === 1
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
                <DataList
                  empty={
                    desktopMode
                      ? "No folders connected yet. Choose your project folder to get started."
                      : "Connect a repository from VS Code to see it here."
                  }
                >
                  {desktopMode
                    ? localRepositories.map((repo) => (
                        <div
                          className="dataRow localRepositoryRow"
                          key={repo.repositoryId}
                        >
                          <span className="repoGlyph">R</span>
                          <div>
                            <strong>{repo.name}</strong>
                            <span title={repo.rootPath}>{repo.rootPath}</span>
                            <span>
                              {repo.stats?.fileCount ?? 0} files ·{" "}
                              {repo.stats?.symbolCount ?? 0} symbols
                              {repo.frameworks.length
                                ? " · " + repo.frameworks.join(", ")
                                : ""}
                            </span>
                          </div>
                        </div>
                      ))
                    : repositories.map((repo) => (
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

function MeetingTable({
  meetings,
  onEmptyAction,
}: {
  meetings: Meeting[];
  onEmptyAction: () => void;
}) {
  return (
    <div className="meetingTable">
      <div className="meetingTableHead">
        <span>Title</span>
        <span>Duration</span>
        <span>Status</span>
        <span>Date</span>
      </div>
      {meetings.length ? (
        meetings.map((meeting) => (
          <div className="meetingTableRow" key={meeting.id}>
            <strong>{meeting.title}</strong>
            <span>
              {meeting.endedAt
                ? `${Math.max(1, Math.round((Date.parse(meeting.endedAt) - Date.parse(meeting.startedAt)) / 60000))} min`
                : "—"}
            </span>
            <span className="meetingStatus">{meeting.status}</span>
            <time dateTime={meeting.startedAt}>
              {new Date(meeting.startedAt).toLocaleDateString()}
            </time>
          </div>
        ))
      ) : (
        <div className="meetingTableEmpty">
          <NavIcon name="calendar" />
          <strong>No meetings yet</strong>
          <span>
            Start a session to capture your first engineering meeting.
          </span>
          <button className="button outlineAccent" onClick={onEmptyAction}>
            <NavIcon name="play" />
            Start a session
          </button>
        </div>
      )}
    </div>
  );
}

function NavIcon({ name }: { name: string }) {
  const common = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  const paths: Record<string, ReactNode> = {
    home: (
      <>
        <path d="m3 10 9-7 9 7" />
        <path d="M5 9v11h14V9M9 20v-6h6v6" />
      </>
    ),
    calendar: (
      <>
        <rect x="3" y="5" width="18" height="16" rx="2" />
        <path d="M16 3v4M8 3v4M3 10h18" />
      </>
    ),
    layers: (
      <>
        <path d="m12 3 9 5-9 5-9-5 9-5Z" />
        <path d="m3 12 9 5 9-5M3 16l9 5 9-5" />
      </>
    ),
    sparkles: (
      <>
        <path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z" />
        <path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" />
      </>
    ),
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path
          d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.6a8 8 0 0 1-1.8 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.8-1l-1.7.6-1.4-2.4 1.4-1.1a7 7 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.6a8 8 0 0 1 1.8-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.8 1l1.7-.6 1.4 2.4-1.4 1.1a7 7 0 0 1 0 2Z"
          transform="translate(-1 -1) scale(1.08)"
        />
      </>
    ),
    search: (
      <>
        <circle cx="10.8" cy="10.8" r="6.8" />
        <path d="m16 16 4.5 4.5" />
      </>
    ),
    shield: (
      <>
        <path d="M12 3 20 6v5c0 5-3.4 8.5-8 10-4.6-1.5-8-5-8-10V6l8-3Z" />
        <path d="m9 12 2 2 4-4" />
      </>
    ),
    play: <path d="m8 5 11 7-11 7V5Z" />,
    mic: (
      <>
        <rect x="9" y="3" width="6" height="12" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3m-4 0h8" />
      </>
    ),
    volume: (
      <>
        <path d="M4 10v4h4l5 4V6l-5 4H4Z" />
        <path d="M17 9a5 5 0 0 1 0 6m2-9a9 9 0 0 1 0 12" />
      </>
    ),
    monitor: (
      <>
        <rect x="3" y="4" width="18" height="13" rx="2" />
        <path d="M8 21h8m-4-4v4" />
      </>
    ),
    laptop: (
      <>
        <rect x="5" y="4" width="14" height="11" rx="1" />
        <path d="M2 19h20l-2-4H4l-2 4Z" />
      </>
    ),
    code: (
      <>
        <path d="m8 8-4 4 4 4m8-8 4 4-4 4m-2-11-4 14" />
      </>
    ),
    plus: (
      <>
        <path d="M12 5v14M5 12h14" />
      </>
    ),
    cube: (
      <>
        <path d="m12 3 9 5v8l-9 5-9-5V8l9-5Z" />
        <path d="m3 8 9 5 9-5m-9 5v8" />
      </>
    ),
    cpu: (
      <>
        <rect x="6" y="6" width="12" height="12" rx="2" />
        <path d="M9 9h6v6H9zM9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4" />
      </>
    ),
  };
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      {...common}
    >
      {paths[name] ?? paths.sparkles}
    </svg>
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
