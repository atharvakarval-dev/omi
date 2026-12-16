import { Children, Suspense, lazy, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type { ExplorerEntry, ExplorerHit, Readiness } from "@omi/contracts";
import { EngineeringNotes } from "./EngineeringNotes";
import { DesktopControls } from "./DesktopControls";
import { LiveOrb } from "./LiveOrb";
import { SessionAction } from "./SessionAction";
import {
  IntelligenceTasks,
  readWorkspaceItems,
  type AnalysisSession,
  type IntelligenceTask,
} from "./IntelligenceTasks";

const IntelligencePanel = lazy(() =>
  import("./IntelligencePanel").then((module) => ({
    default: module.IntelligencePanel,
  })),
);
import {
  createMeeting,
  getExplorerDirectory,
  getExplorerDiff,
  getExplorerContent,
  getInstallationToken,
  getReadiness,
  listMeetings,
  listRepositories,
  openExplorerFile,
  saveInstallationToken,
  searchExplorer,
  stopMeeting,
  type Meeting,
  type LocalRepository,
  type Repository,
} from "./api";

const navigation = [
  {
    label: "Workspace",
    items: [
      { label: "Home", icon: "home", shortcut: "1" },
      { label: "Intelligence", icon: "sparkles", shortcut: "5" },
      { label: "Meetings", icon: "calendar", shortcut: "2" },
      { label: "Memory", icon: "notes", shortcut: "3" },
      { label: "Tasks", icon: "check", shortcut: "8" },
      { label: "Repositories", icon: "layers", shortcut: "4" },
    ],
  },
  {
    label: "Manage",
    items: [
      { label: "Integrations", icon: "cpu", shortcut: "6" },
      { label: "Settings", icon: "settings", shortcut: "7" },
    ],
  },
];
const destinations = navigation.flatMap((group) => group.items);

export function App() {
  const desktopMode = Boolean(window.omiDesktop);
  const [readiness, setReadiness] = useState<Readiness>();
  const [error, setError] = useState<string>();
  const [activeNav, setActiveNav] = useState("Home");
  const [analysisView, setAnalysisView] = useState<{
    revision: number;
    id?: string;
    meetingSessionId?: string;
  }>();
  const [sessions, setSessions] = useState(() =>
    readWorkspaceItems<AnalysisSession>(sessionStorage, "omi.analysisSessions"),
  );
  const [tasks, setTasks] = useState(() =>
    readWorkspaceItems<IntelligenceTask>(localStorage, "omi.intelligenceTasks"),
  );
  function openAnalysis(id?: string) {
    setAnalysisView((view) => ({ revision: (view?.revision ?? 0) + 1, id }));
    setActiveNav("Intelligence");
  }
  function rememberAnalysis(session: AnalysisSession) {
    setSessions((current) =>
      [session, ...current.filter((item) => item.id !== session.id)].slice(
        0,
        30,
      ),
    );
  }
  useEffect(() => {
    sessionStorage.setItem("omi.analysisSessions", JSON.stringify(sessions));
  }, [sessions]);
  useEffect(() => {
    if (activeNav === "Intelligence")
      setAnalysisView((view) => view ?? { revision: 0 });
  }, [activeNav]);
  function saveTask(task: IntelligenceTask) {
    const next = [task, ...tasks.filter((item) => item.noteId !== task.noteId)];
    localStorage.setItem("omi.intelligenceTasks", JSON.stringify(next));
    setTasks(next);
  }
  const [railCollapsed, setRailCollapsed] = useState(
    () => localStorage.getItem("omi.railCollapsed") === "true",
  );
  const [pageQuery, setPageQuery] = useState("");
  const switcher = useRef<HTMLDialogElement>(null);
  const filteredPages = destinations.filter((item) =>
    item.label.toLowerCase().includes(pageQuery.trim().toLowerCase()),
  );
  function openSwitcher() {
    setPageQuery("");
    if (!switcher.current?.open) switcher.current?.showModal();
  }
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
  const [desktopSummary, setDesktopSummary] = useState<{
    agentState: string;
    modelCount: number;
    memoryGb: string;
    cpuThreads: number;
  }>();
  const overviewRepositories = desktopMode
    ? localRepositories.map((repo) => ({
        id: repo.repositoryId,
        name: repo.name,
        detail: repo.rootPath,
      }))
    : repositories.map((repo) => ({
        id: repo.id,
        name: repo.name,
        detail: repo.defaultBranch || "Branch not detected",
      }));
  useEffect(() => {
    localStorage.setItem("omi.railCollapsed", String(railCollapsed));
  }, [railCollapsed]);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      const hasModifier = event.ctrlKey || event.metaKey;
      if (hasModifier && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openSwitcher();
      } else if (
        hasModifier &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "n" &&
        !switcher.current?.open
      ) {
        event.preventDefault();
        openAnalysis();
      } else if (hasModifier && !event.altKey && event.code === "Backslash") {
        event.preventDefault();
        setRailCollapsed((value) => !value);
      } else if (
        event.altKey &&
        !hasModifier &&
        !event.shiftKey &&
        !switcher.current?.open
      ) {
        const destination = destinations.find(
          (item) => item.shortcut === event.key,
        );
        if (!destination) return;
        event.preventDefault();
        setActiveNav(destination.label);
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
      setReadiness(undefined);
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
    <div className="shell" data-rail-collapsed={railCollapsed}>
      <aside className="rail" aria-label="Primary navigation">
        <button
          className="brandRow"
          type="button"
          aria-label="Omi home"
          onClick={() => setActiveNav("Home")}
        >
          <LiveOrb variant="custom" size={44} />
          <div className="brandName">
            <strong>Omi</strong>
            <span>Engineering memory</span>
          </div>
        </button>
        <button
          className="navButton intelligenceNew"
          aria-label="New session"
          aria-keyshortcuts="Control+n Meta+n"
          onClick={() => openAnalysis()}
        >
          <NavIcon name="plus" />
          <span>New session</span>
          <kbd>Ctrl N</kbd>
        </button>
        <nav className="railNavigation" aria-label="Workspace pages">
          {navigation.map((group) => (
            <div
              className="navGroup"
              key={group.label}
              role="group"
              aria-label={group.label}
            >
              <span className="railGroupLabel">{group.label}</span>
              {group.items.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  className={
                    "navButton " + (activeNav === item.label ? "selected" : "")
                  }
                  onClick={() => setActiveNav(item.label)}
                  aria-label={item.label}
                  title={item.label + " (Alt+" + item.shortcut + ")"}
                  aria-keyshortcuts={"Alt+" + item.shortcut}
                  aria-current={activeNav === item.label ? "page" : undefined}
                >
                  <NavIcon name={item.icon} />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        {sessions.length > 0 && (
          <div className="railAnalysisHistory" aria-label="Recent sessions">
            <span className="railGroupLabel">Recent sessions</span>
            {sessions.slice(0, 3).map((session) => (
              <button
                className="navButton"
                key={session.id}
                onClick={() => openAnalysis(session.id)}
              >
                <NavIcon name="clock" />
                <span>{session.title}</span>
              </button>
            ))}
          </div>
        )}
        <div className="railBottom">
          <div
            className="deviceState"
            data-connected={desktopMode || Boolean(token)}
          >
            <i />
            <div>
              <strong>
                {desktopMode
                  ? "Local workspace"
                  : token
                    ? "Workspace connected"
                    : "Workspace not connected"}
              </strong>
              <span>
                {desktopMode ? "Omi desktop" : "Omi engineering memory"}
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
            <button
              type="button"
              className="railToggle"
              aria-expanded={!railCollapsed}
              aria-label={
                railCollapsed ? "Expand navigation" : "Collapse navigation"
              }
              title={
                (railCollapsed ? "Expand" : "Collapse") +
                " navigation (Ctrl+\\)"
              }
              onClick={() => setRailCollapsed((value) => !value)}
            >
              <NavIcon name="sidebar" />
            </button>
            <strong>{activeNav}</strong>
          </div>
          <div className="topbarRight">
            <button
              className="searchTrigger"
              onClick={openSwitcher}
              aria-label="Go to page"
              aria-haspopup="dialog"
              aria-keyshortcuts="Control+K Meta+K"
            >
              <NavIcon name="search" />
              <span>Go to page</span>
              <kbd>Ctrl K</kbd>
            </button>
            <span className="privacyState">
              <NavIcon name="shield" />
              <span>Privacy: Local only</span>
            </span>
          </div>
        </header>
        <dialog
          ref={switcher}
          className="pageSwitcher"
          aria-labelledby="page-switcher-title"
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!filteredPages[0]) return;
              setActiveNav(filteredPages[0].label);
              switcher.current?.close();
            }}
          >
            <div className="pageSwitcherHeader">
              <label id="page-switcher-title" htmlFor="page-query">
                Go to page
              </label>
              <button
                type="button"
                className="railToggle"
                aria-label="Close page switcher"
                onClick={() => switcher.current?.close()}
              >
                ×
              </button>
            </div>
            <input
              className="textInput"
              id="page-query"
              value={pageQuery}
              autoFocus
              placeholder="Filter workspace pages"
              onChange={(event) => setPageQuery(event.target.value)}
            />
            <ul>
              {filteredPages.map((item) => (
                <li key={item.label}>
                  <button
                    type="button"
                    className="navButton"
                    onClick={() => {
                      setActiveNav(item.label);
                      switcher.current?.close();
                    }}
                  >
                    <NavIcon name={item.icon} />
                    <span>{item.label}</span>
                    <kbd>Alt {item.shortcut}</kbd>
                  </button>
                </li>
              ))}
            </ul>
            {filteredPages.length === 0 && (
              <p role="status">No matching pages.</p>
            )}
          </form>
        </dialog>
        <div className="content">
          <div hidden={activeNav !== "Home"}>
            <>
              <section className="overviewHeading">
                <div>
                  <h1>Home</h1>
                  <p>
                    Capture discussions, code context and decisions from your
                    engineering meetings.
                  </p>
                </div>
              </section>
              {desktopMode ? (
                <DesktopControls
                  onStatusReady={setDesktopSummary}
                  onAskMeeting={(meetingSessionId) => {
                    setAnalysisView((view) => ({
                      revision: (view?.revision ?? 0) + 1,
                      meetingSessionId,
                    }));
                    setActiveNav("Intelligence");
                  }}
                />
              ) : token ? (
                <form className="panel overviewSession" onSubmit={startMeeting}>
                  <h2>New meeting</h2>
                  <p>Use Omi desktop to capture audio or screen activity.</p>
                  <div className="sessionForm">
                    <label htmlFor="overview-meeting-title">
                      Meeting title
                    </label>
                    <input
                      id="overview-meeting-title"
                      className="textInput"
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      placeholder="Engineering session"
                      maxLength={240}
                      required
                    />
                    <SessionAction
                      type="submit"
                      disabled={busy || !title.trim()}
                    >
                      {busy ? "Starting…" : "Start session"}
                    </SessionAction>
                  </div>
                </form>
              ) : (
                <ConnectCard
                  tokenDraft={tokenDraft}
                  setTokenDraft={setTokenDraft}
                  connect={connect}
                />
              )}
              <section className="overviewLower">
                <article className="panel overviewMeetings">
                  <div className="overviewSectionHeader">
                    <h2>
                      {desktopMode ? "Workspace meetings" : "Recent meetings"}
                    </h2>
                    <button
                      className="textButton"
                      onClick={() => setActiveNav("Meetings")}
                    >
                      View all <span aria-hidden="true">→</span>
                    </button>
                  </div>
                  <MeetingTable
                    meetings={meetings.slice(0, 5)}
                    desktopMode={desktopMode}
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
                  {overviewRepositories.length ? (
                    <DataList empty="">
                      <>
                        {overviewRepositories.slice(0, 3).map((repo) => (
                          <div className="dataRow" key={repo.id}>
                            <span className="repoGlyph">R</span>
                            <div>
                              <strong>{repo.name}</strong>
                              <span>{repo.detail}</span>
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
                          state={
                            desktopSummary?.agentState === "ready"
                              ? "ready"
                              : !desktopSummary ||
                                  desktopSummary.agentState === "starting"
                                ? "starting"
                                : "waiting"
                          }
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
          </div>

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
            <section className="page repositoriesPage">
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
              {desktopMode && !localRepositories.length && (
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
                {desktopMode ? (
                  <RepositoryExplorer
                    repositories={localRepositories}
                    onRefresh={() => void refreshWorkspace()}
                  />
                ) : (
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
                )}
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

          {activeNav === "Memory" && (
            <EngineeringNotes onAnalyze={() => setActiveNav("Intelligence")} />
          )}
          {activeNav === "Tasks" && (
            <IntelligenceTasks
              tasks={tasks}
              onAnalyze={() => openAnalysis()}
              onOpen={openAnalysis}
            />
          )}

          {activeNav === "Integrations" && (
            <section className="page">
              <div className="pageHeader">
                <div>
                  <h1>Integrations</h1>
                  <p>Check the connections available to this workspace.</p>
                </div>
              </div>
              <div className="panel integrationList">
                <Service
                  label="Workspace API"
                  state={
                    readiness?.status === "ok"
                      ? "ready"
                      : desktopMode
                        ? "later"
                        : "waiting"
                  }
                  detail={
                    readiness?.status === "ok"
                      ? "API health check passed."
                      : desktopMode
                        ? "Desktop uses the local agent for this workspace."
                        : readiness?.status === "degraded"
                          ? "The API reported degraded dependencies."
                          : "The workspace API is unavailable."
                  }
                />
                <Service
                  label="Desktop agent"
                  state={
                    desktopSummary?.agentState === "ready" ? "ready" : "waiting"
                  }
                  detail={
                    desktopSummary?.agentState ??
                    (desktopMode
                      ? "Checking desktop agent"
                      : "Open Omi desktop to start its bundled agent.")
                  }
                />
                <button
                  className="button secondary"
                  onClick={() => setActiveNav("Settings")}
                >
                  Open settings
                </button>
                <button
                  className="button secondary"
                  onClick={() => setActiveNav("Intelligence")}
                >
                  View local inference
                </button>
              </div>
            </section>
          )}

          {(activeNav === "Intelligence" || analysisView) && (
            <div hidden={activeNav !== "Intelligence"}>
              <Suspense
                fallback={
                  <div className="panel">Loading local intelligence…</div>
                }
              >
                <IntelligencePanel
                  key={analysisView?.revision ?? 0}
                  initialJobId={analysisView?.id}
                  initialMeetingSessionId={analysisView?.meetingSessionId}
                  sessions={sessions}
                  tasks={tasks}
                  onRemember={rememberAnalysis}
                  onSaveTask={saveTask}
                  onOpen={openAnalysis}
                  onRepositories={() => setActiveNav("Repositories")}
                  onTasks={() => setActiveNav("Tasks")}
                />
              </Suspense>
            </div>
          )}

          {error && activeNav !== "Intelligence" && activeNav !== "Tasks" && (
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
  desktopMode,
}: {
  meetings: Meeting[];
  desktopMode: boolean;
}) {
  if (meetings.length === 0) {
    return (
      <div className="meetingTableEmpty">
        <NavIcon name="calendar" />
        <strong>No meetings yet</strong>
        <span>
          {desktopMode
            ? "Desktop session activity appears in the capture panel."
            : "Your meetings will appear here once you start one."}
        </span>
      </div>
    );
  }

  return (
    <table className="meetingTable" aria-label="Recent meetings">
      <thead>
        <tr>
          <th scope="col">Title</th>
          <th scope="col">Duration</th>
          <th scope="col">Status</th>
          <th scope="col">Date</th>
        </tr>
      </thead>
      <tbody>
        {meetings.map((meeting) => (
          <tr key={meeting.id}>
            <th scope="row">{meeting.title}</th>
            <td>
              {meeting.endedAt
                ? `${Math.max(1, Math.round((Date.parse(meeting.endedAt) - Date.parse(meeting.startedAt)) / 60000))} min`
                : "—"}
            </td>
            <td className="meetingStatus">{meeting.status}</td>
            <td>
              <time dateTime={meeting.startedAt}>
                {new Date(meeting.startedAt).toLocaleDateString()}
              </time>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RepositoryExplorer({
  repositories,
  onRefresh,
}: {
  repositories: LocalRepository[];
  onRefresh: () => void;
}) {
  const [selectedId, setSelectedId] = useState(
    repositories[0]?.repositoryId ?? "",
  );
  const [query, setQuery] = useState("");
  const [searchKind, setSearchKind] = useState<"file" | "symbol">("file");
  const [expanded, setExpanded] = useState<Set<string>>(new Set([""]));
  const [directories, setDirectories] = useState<
    Record<string, ExplorerEntry[]>
  >({});
  const [hits, setHits] = useState<ExplorerHit[]>([]);
  const [diff, setDiff] = useState<{ path: string; patch: string }>();
  const [selectedPath, setSelectedPath] = useState("");
  const [fileContent, setFileContent] = useState<string>();
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string>();
  const [viewMode, setViewMode] = useState<"source" | "changes">("source");
  const [selectedLine, setSelectedLine] = useState<number>();
  const codePane = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setFileContent(undefined);
    setDiff(undefined);
    setFileError(undefined);
    if (!selectedPath || !selectedId) return;
    let cancelled = false;
    setFileLoading(true);
    const request =
      viewMode === "source"
        ? getExplorerContent(selectedId, selectedPath).then((result) => {
            if (!cancelled) setFileContent(result.content);
          })
        : getExplorerDiff(selectedId, selectedPath).then((result) => {
            if (!cancelled)
              setDiff({ path: selectedPath, patch: result.patch });
          });
    request
      .catch((err) => {
        if (!cancelled)
          setFileError(
            err instanceof Error ? err.message : "Could not load file.",
          );
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, selectedPath, viewMode]);

  useEffect(() => {
    if (selectedLine && fileContent !== undefined)
      codePane.current
        ?.querySelector(`[data-line="${selectedLine}"]`)
        ?.scrollIntoView({ block: "center" });
  }, [fileContent, selectedLine]);

  useEffect(() => {
    if (!repositories.some((repo) => repo.repositoryId === selectedId)) {
      setSelectedId(repositories[0]?.repositoryId ?? "");
      setDirectories({});
      setExpanded(new Set([""]));
    }
  }, [repositories, selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    setLoading(true);
    getExplorerDirectory(selectedId, "")
      .then((directory) => {
        if (!cancelled) setDirectories({ "": directory.entries });
      })
      .catch((err) => {
        if (!cancelled)
          setError(
            err instanceof Error ? err.message : "Could not read repository.",
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const toggleDirectory = async (path: string) => {
    if (expanded.has(path)) {
      setExpanded((current) => {
        const next = new Set(current);
        next.delete(path);
        return next;
      });
      return;
    }
    setExpanded((current) => new Set(current).add(path));
    if (!directories[path]) {
      try {
        const directory = await getExplorerDirectory(selectedId, path);
        setDirectories((current) => ({
          ...current,
          [path]: directory.entries,
        }));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not read folder.");
      }
    }
  };

  const runSearch = async () => {
    if (!selectedId || !query.trim()) {
      setHits([]);
      return;
    }
    try {
      setHits(
        (await searchExplorer(selectedId, query.trim(), searchKind)).hits,
      );
      setError(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed.");
    }
  };

  const openFile = (path: string, line?: number) => {
    setSelectedPath(path);
    setSelectedLine(line);
    setViewMode("source");
    setHits([]);
  };

  const showDiff = (path: string) => {
    setSelectedPath(path);
    setViewMode("changes");
    setHits([]);
  };

  const renderDirectory = (path: string, depth = 0): ReactNode => (
    <div role="tree" aria-label="Repository files">
      {(directories[path] ?? []).map((entry) => {
        const entryName = entry.path.split("/").pop() ?? entry.path;
        const isExpanded = expanded.has(entry.path);
        return (
          <div key={entry.path}>
            <button
              type="button"
              className={`explorerRow ${selectedPath === entry.path ? "selected" : ""}`}
              style={{ paddingLeft: 8 + depth * 16 }}
              onClick={() =>
                entry.kind === "directory"
                  ? void toggleDirectory(entry.path)
                  : void openFile(entry.path)
              }
              onContextMenu={(event) => {
                event.preventDefault();
                if (entry.kind === "file" && entry.gitStatus)
                  void showDiff(entry.path);
              }}
            >
              <span
                className={`treeIcon ${entry.kind === "directory" ? "treeFolder" : "treeFile"}`}
              >
                {entry.kind === "directory" && (
                  <span className={`treeCaret ${isExpanded ? "open" : ""}`} />
                )}
              </span>
              <span>{entryName}</span>
              {entry.indexed && <span className="indexedDot" title="Indexed" />}
              {entry.gitStatus && (
                <span className={`gitStatus ${entry.gitStatus}`}>
                  {entry.gitStatus === "untracked"
                    ? "U"
                    : entry.gitStatus[0]?.toUpperCase()}
                </span>
              )}
            </button>
            {entry.kind === "directory" &&
              isExpanded &&
              renderDirectory(entry.path, depth + 1)}
          </div>
        );
      })}
    </div>
  );

  if (!repositories.length) {
    return (
      <div className="repositoryEmpty">
        <strong>No repositories connected</strong>
        <span>Add a project folder to inspect indexed files.</span>
      </div>
    );
  }

  return (
    <div className="repositoryExplorer">
      <div className="explorerHead">
        <div>
          <span className="kicker">EXPLORER</span>
          <strong>
            {
              repositories.find((repo) => repo.repositoryId === selectedId)
                ?.name
            }
          </strong>
          <span className="explorerRoot">
            Local workspace · changes stay on this device
          </span>
        </div>
        <span className="explorerMode">LOCAL INDEX</span>
      </div>
      <div className="explorerToolbar">
        <label>
          <span>Repository</span>
          <select
            value={selectedId}
            onChange={(event) => {
              setSelectedId(event.target.value);
              setDirectories({});
              setExpanded(new Set([""]));
              setHits([]);
              setDiff(undefined);
              setSelectedPath("");
            }}
          >
            {repositories.map((repo) => (
              <option key={repo.repositoryId} value={repo.repositoryId}>
                {repo.name}
              </option>
            ))}
          </select>
        </label>
        <label className="explorerSearch">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void runSearch();
            }}
            placeholder="Search files or symbols"
          />
        </label>
        <select
          aria-label="Search kind"
          value={searchKind}
          onChange={(event) =>
            setSearchKind(event.target.value as "file" | "symbol")
          }
        >
          <option value="file">Files</option>
          <option value="symbol">Symbols</option>
        </select>
        <button className="refresh" type="button" onClick={onRefresh}>
          Refresh
        </button>
      </div>
      {error && <div className="notice repositoryError">{error}</div>}
      <div className="explorerLayout">
        <div className="explorerTree" aria-busy={loading}>
          {renderDirectory("")}
        </div>
        <div className="explorerDetails">
          {hits.length > 0 ? (
            <>
              <div className="inspectorHeader">
                <div>
                  <span className="kicker">SEARCH RESULTS</span>
                  <h3>{hits.length} matches</h3>
                </div>
              </div>
              {hits.map((hit) => (
                <button
                  type="button"
                  className="searchHit"
                  key={`${hit.path}:${hit.line ?? ""}:${hit.symbol ?? ""}`}
                  onClick={() => void openFile(hit.path, hit.line ?? undefined)}
                >
                  <strong>{hit.symbol ?? hit.path}</strong>
                  <span>
                    {hit.path}
                    {hit.line ? `:${hit.line}` : ""}
                  </span>
                </button>
              ))}
            </>
          ) : selectedPath ? (
            <>
              <div className="fileTabBar">
                <span className="fileTab" title={selectedPath}>
                  <NavIcon name="code" />
                  {selectedPath.split("/").pop()}
                </span>
                <button
                  type="button"
                  className="editorAction"
                  onClick={() =>
                    void openExplorerFile(
                      selectedId,
                      selectedPath,
                      selectedLine,
                    ).catch((err) =>
                      setError(
                        err instanceof Error
                          ? err.message
                          : "Could not open editor.",
                      ),
                    )
                  }
                >
                  Open in editor
                </button>
                <button
                  type="button"
                  className="editorAction"
                  aria-label="Close file"
                  onClick={() => setSelectedPath("")}
                >
                  Close
                </button>
              </div>
              <div className="fileBreadcrumb">
                <span title={selectedPath}>
                  {selectedPath.split("/").join(" / ")}
                </span>
                <div className="fileViewSwitch" aria-label="File view">
                  <button
                    type="button"
                    aria-pressed={viewMode === "source"}
                    onClick={() => setViewMode("source")}
                  >
                    Source
                  </button>
                  <button
                    type="button"
                    aria-pressed={viewMode === "changes"}
                    onClick={() => setViewMode("changes")}
                  >
                    Changes
                  </button>
                </div>
              </div>
              <div
                className="codePane"
                ref={codePane}
                aria-busy={fileLoading}
                tabIndex={0}
                aria-label={`${viewMode === "source" ? "Source" : "Changes"} for ${selectedPath}`}
              >
                {fileLoading ? (
                  <div className="fileMessage" role="status">
                    Loading {viewMode}…
                  </div>
                ) : fileError ? (
                  <div className="fileMessage" role="alert">
                    {fileError}
                  </div>
                ) : viewMode === "source" ? (
                  <pre className="sourceCode">
                    {(fileContent ?? "").split("\n").map((line, index) => (
                      <div
                        key={index}
                        data-line={index + 1}
                        className={`codeLine ${selectedLine === index + 1 ? "highlightedLine" : ""}`}
                      >
                        <span className="lineNumber" aria-hidden="true">
                          {index + 1}
                        </span>
                        <code>{line || " "}</code>
                      </div>
                    ))}
                  </pre>
                ) : diff?.patch ? (
                  <pre className="sourceCode diffCode">
                    {diff.patch.split("\n").map((line, index) => (
                      <div
                        key={index}
                        className={`codeLine ${line.startsWith("+") ? "diffAdded" : line.startsWith("-") ? "diffRemoved" : line.startsWith("@@") ? "diffHunk" : ""}`}
                      >
                        <code>{line || " "}</code>
                      </div>
                    ))}
                  </pre>
                ) : (
                  <div className="fileMessage">
                    No working-tree changes for this file.
                  </div>
                )}
              </div>
              <div className="editorStatus">
                <span>
                  {viewMode === "source" && fileContent !== undefined
                    ? `${fileContent.split("\n").length} lines`
                    : "Working tree"}
                </span>
                <span>Read only · UTF-8</span>
              </div>
            </>
          ) : (
            <div className="explorerDetailEmpty">
              <strong>Inspect repository context</strong>
              <span>
                Select a file to read its source here. Switch to Changes to
                review its working-tree diff.
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function NavIcon({ name }: { name: string }) {
  const common = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  const paths: Record<string, ReactNode> = {
    check: <path d="m5 12 4 4L19 6" />,
    arrow: <path d="M4 12h15m-6-6 6 6-6 6" />,
    clock: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 7v5h4" />
      </>
    ),
    close: <path d="m6 6 12 12M18 6 6 18" />,
    sidebar: (
      <>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M9 5v14" />
      </>
    ),
    notes: (
      <>
        <rect x="5" y="3" width="14" height="18" rx="2" />
        <path d="M9 8h6m-6 4h6m-6 4h4" />
      </>
    ),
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
        <path d="M4 7h10m4 0h2M4 17h3m4 0h9" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="9" cy="17" r="2" />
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
