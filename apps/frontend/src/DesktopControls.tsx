import { useEffect, useRef, useState } from "react";
import type {
  OCRJob,
  SessionTimelineEvent,
  VisualEvidence,
} from "@omi/contracts";
import type { AutomaticScreenCaptureStatus } from "@omi/capture-sdk";
import { AudioCapture, type AudioRef } from "./audio-capture";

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
  const [screenMonitor, setScreenMonitor] =
    useState<AutomaticScreenCaptureStatus>({
      state: "idle",
      capturesInSession: 0,
    });
  const [captureIntervalMs, setCaptureIntervalMs] = useState(2000);
  const [captureThreshold, setCaptureThreshold] = useState(55);
  const [visualRuntime, setVisualRuntime] = useState<{
    available: boolean;
    detail: string;
  } | null>(null);
  const [visualJobs, setVisualJobs] = useState<readonly OCRJob[]>([]);
  const [visualEvidence, setVisualEvidence] = useState<
    readonly VisualEvidence[]
  >([]);
  const [screenshotPreview, setScreenshotPreview] = useState<{
    evidenceId: string;
    url: string;
  }>();
  const [agentState, setAgentState] = useState("starting");
  const [modelLabel, setModelLabel] = useState("Checking local model…");
  const [ramLabel, setRamLabel] = useState("");
  const [diskBytes, setDiskBytes] = useState(0);
  const [error, setError] = useState<string>();
  const [audioRuntime, setAudioRuntime] = useState<{
    available: boolean;
    detail: string;
    model?: string;
  } | null>(null);
  const [audioMode, setAudioMode] = useState<
    "live" | "deferred" | "capture-only"
  >("deferred");
  const [chunkSeconds, setChunkSeconds] = useState<2 | 3 | 5>(3);
  const [audioRefs, setAudioRefs] = useState<readonly AudioRef[]>([]);
  const [audioJobs, setAudioJobs] = useState<
    readonly { id: string; status: string; progress: number; error?: string }[]
  >([]);
  const [transcripts, setTranscripts] = useState<
    readonly {
      id: string;
      artifactId: string;
      startOffsetMs: number;
      endOffsetMs: number;
      text: string;
      model: { provider: string };
    }[]
  >([]);
  const [transcriptRevisions, setTranscriptRevisions] = useState<
    readonly { segmentId: string; text: string; revisedAt: string }[]
  >([]);
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [microphoneId, setMicrophoneId] = useState("");
  const [audioLevels, setAudioLevels] = useState({
    microphone: 0,
    system_audio: 0,
  });
  const [recordingElapsed, setRecordingElapsed] = useState(0);
  const [retentionDays, setRetentionDays] = useState(30);
  const audioCapture = useRef<AudioCapture | undefined>(undefined);
  const stopHandler = useRef<() => void>(() => undefined);
  const selectedSession = useRef<DesktopSession | null>(null);
  selectedSession.current = session;
  const audioRefsRef = useRef<AudioRef[]>([]);
  const liveSubmitted = useRef(0);
  const livePromises = useRef<Promise<void>[]>([]);
  const refresh = async () => {
    if (!desktop) return;
    try {
      const status = await desktop.getStatus();
      setAgentState(status.agent.state);
      if (status.session) {
        if (selectedSession.current?.id !== status.session.id) {
          audioRefsRef.current = [];
          setAudioRefs([]);
          setAudioJobs([]);
          setTranscripts([]);
          setTranscriptRevisions([]);
        }
        setSession(status.session);
      }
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
      setScreenMonitor(await desktop.getScreenMonitorStatus());
      const targetSession = status.session ?? selectedSession.current;
      if (targetSession) {
        const transcription = await desktop
          .getTranscriptionSession(targetSession.id)
          .catch(() => ({ jobs: [], segments: [], revisions: [] }));
        setAudioJobs(transcription.jobs as typeof audioJobs);
        setTranscripts(transcription.segments as typeof transcripts);
        setTranscriptRevisions(transcription.revisions);
        const visual = await desktop
          .getVisualSession(targetSession.id)
          .catch(() => ({ jobs: [], evidence: [] }));
        setVisualJobs(visual.jobs);
        setVisualEvidence(visual.evidence);
      }
      setDiskBytes((await desktop.getDiskUsage()).bytes);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not read desktop status.",
      );
    }
  };
  useEffect(() => {
    if (!desktop) return;
    void refresh();
    void desktop
      .getTranscriptionRuntime()
      .then(setAudioRuntime)
      .catch(() =>
        setAudioRuntime({
          available: false,
          detail: "Local transcription status is unavailable.",
        }),
      );
    void desktop
      .getVisualRuntime()
      .then(setVisualRuntime)
      .catch(() =>
        setVisualRuntime({
          available: false,
          detail: "Configure a local Tesseract executable to enable OCR.",
        }),
      );
    void navigator.mediaDevices
      ?.enumerateDevices()
      .then((devices) =>
        setMicrophones(
          devices.filter((device) => device.kind === "audioinput"),
        ),
      )
      .catch(() => undefined);
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(
    () => desktop?.onStopRequested(() => stopHandler.current()),
    [desktop],
  );
  useEffect(() => {
    if (!desktop) return;
    const unsubscribeStatus = desktop.onScreenCaptureStatus(setScreenMonitor);
    const unsubscribeError = desktop.onCaptureError(setError);
    return () => {
      unsubscribeStatus();
      unsubscribeError();
    };
  }, [desktop]);
  useEffect(() => {
    const current = screenshotPreview;
    return () => {
      if (current) URL.revokeObjectURL(current.url);
    };
  }, [screenshotPreview]);
  useEffect(() => {
    if (session && desktop)
      void desktop
        .getSessionRetention(session.id)
        .then(setRetentionDays)
        .catch(() => undefined);
  }, [session?.id]);
  useEffect(() => {
    if (!session || session.status !== "recording") return;
    const timer = window.setInterval(
      () =>
        setRecordingElapsed(
          Math.max(0, Date.now() - Date.parse(session.startedAt)),
        ),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [session?.id, session?.startedAt, session?.status]);
  if (!desktop) return null;
  const begin = async () => {
    try {
      setSession(await desktop.startSession(title));
      audioRefsRef.current = [];
      setAudioRefs([]);
      setEvents([]);
      setAudioJobs([]);
      setTranscripts([]);
      setTranscriptRevisions([]);
      setVisualJobs([]);
      setVisualEvidence([]);
      liveSubmitted.current = 0;
      livePromises.current = [];
      setError(undefined);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start session.");
    }
  };
  const stop = async () => {
    try {
      await desktop.stopScreenMonitor().catch(() => undefined);
      await audioCapture.current?.stop();
      const refs = audioRefsRef.current;
      await Promise.allSettled(livePromises.current);
      try {
        if (audioMode === "deferred")
          await queueTranscription(refs, "deferred", session?.id);
        if (audioMode === "live" && liveSubmitted.current < refs.length)
          await queueTranscription(
            refs.slice(liveSubmitted.current),
            "live",
            session?.id,
          );
      } catch (e) {
        setError(
          e instanceof Error
            ? e.message
            : "Transcription could not be queued. Saved audio remains available for retry.",
        );
      }
      const ended = await desktop.stopSession();
      if (ended) setSession(ended as DesktopSession);
      audioCapture.current = undefined;
      setSources([]);
      setSourceId("");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not stop session.");
    } finally {
      await desktop.audioStopComplete().catch(() => undefined);
    }
  };
  stopHandler.current = stop;
  const queueTranscription = async (
    refs: readonly AudioRef[],
    mode: "live" | "deferred",
    sessionId: string | undefined,
  ) => {
    if (!sessionId || !refs.length) return;
    for (let start = 0; start < refs.length; start += 100) {
      const result = await desktop.submitTranscription({
        schemaVersion: "1.0",
        sessionId,
        mode,
        chunks: refs.slice(start, start + 100),
      });
      if (result.job) setAudioJobs((old) => [result.job, ...old]);
    }
  };
  const submitLive = async (refs: readonly AudioRef[]) => {
    if (!session || !refs.length) return;
    await queueTranscription(refs, "live", session.id);
  };
  const startAudio = async (source: "microphone" | "system_audio") => {
    if (!session) return;
    if (!audioCapture.current) {
      audioCapture.current = new AudioCapture(
        desktop,
        session.id,
        session.startedAt,
        chunkSeconds,
        (ref) => {
          audioRefsRef.current = [...audioRefsRef.current, ref];
          setAudioRefs(audioRefsRef.current);
          if (
            audioMode === "live" &&
            audioRefsRef.current.length - liveSubmitted.current >= 10
          ) {
            const batch = audioRefsRef.current.slice(liveSubmitted.current);
            const start = liveSubmitted.current;
            liveSubmitted.current = audioRefsRef.current.length;
            const task = submitLive(batch).catch((e) => {
              liveSubmitted.current = Math.min(liveSubmitted.current, start);
              throw e;
            });
            livePromises.current.push(task);
            void task
              .catch((e) =>
                setError(
                  e instanceof Error
                    ? e.message
                    : "Could not queue live transcription.",
                ),
              )
              .finally(() => {
                livePromises.current = livePromises.current.filter(
                  (item) => item !== task,
                );
              });
          }
        },
        (kind, value) => setAudioLevels((old) => ({ ...old, [kind]: value })),
        setError,
      );
    }
    await audioCapture.current.start(source, microphoneId);
    void navigator.mediaDevices
      .enumerateDevices()
      .then((devices) =>
        setMicrophones(
          devices.filter((device) => device.kind === "audioinput"),
        ),
      )
      .catch(() => undefined);
  };
  const playAudio = async (artifactId: string) => {
    try {
      const bytes = await desktop.readArtifact(artifactId);
      const url = URL.createObjectURL(
        new Blob([new Uint8Array(bytes).buffer as ArrayBuffer], {
          type: "audio/wav",
        }),
      );
      const player = new Audio(url);
      player.onended = () => URL.revokeObjectURL(url);
      await player.play();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not play audio.");
    }
  };
  const correctTranscript = async (item: (typeof transcripts)[number]) => {
    const currentText =
      transcriptRevisions
        .filter((revision) => revision.segmentId === item.id)
        .at(-1)?.text ?? item.text;
    const text = window.prompt("Correct this transcript segment:", currentText);
    if (text === null || !text.trim()) return;
    try {
      await desktop.reviseTranscript(item.id, text);
      if (session) {
        const data = await desktop.getTranscriptionSession(session.id);
        setTranscripts(data.segments as typeof transcripts);
        setTranscriptRevisions(data.revisions);
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Could not save transcript correction.",
      );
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
  const startScreenCapture = async () => {
    if (!sourceId) {
      setError("Choose the screen or window that Omi may monitor first.");
      return;
    }
    try {
      const status = await desktop.startScreenMonitor(
        sourceId,
        captureIntervalMs,
        captureThreshold,
      );
      setScreenMonitor(status);
      setError(undefined);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Automatic screen capture could not start.",
      );
    }
  };
  const viewScreenshot = async (item: VisualEvidence) => {
    try {
      const bytes = await desktop.readArtifact(item.artifactId);
      const imageBytes = Uint8Array.from(bytes).buffer;
      const url = URL.createObjectURL(
        new Blob([imageBytes], { type: "image/png" }),
      );
      setScreenshotPreview({ evidenceId: item.id, url });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load screenshot.");
    }
  };
  const refreshVisualSession = async () => {
    if (!session) return;
    const data = await desktop.getVisualSession(session.id);
    setVisualJobs(data.jobs);
    setVisualEvidence(data.evidence);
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
        Audio stays on this device. Each source requires a separate
        confirmation, and the tray and session view show when audio is
        recording.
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
          {session.status !== "recording" && (
            <div className="formRow">
              <input
                className="textInput"
                value={title}
                maxLength={120}
                onChange={(e) => setTitle(e.target.value)}
                aria-label="New session title"
              />
              <button
                className="button primary"
                disabled={!title.trim()}
                onClick={() => void begin()}
              >
                Start another session
              </button>
            </div>
          )}
          {session.status === "recording" && (
            <>
              <div className="captureControls">
                <label>
                  Transcription mode{" "}
                  <select
                    className="textInput"
                    value={audioMode}
                    onChange={(e) =>
                      setAudioMode(e.target.value as typeof audioMode)
                    }
                    aria-label="Transcription mode"
                  >
                    <option value="live">Live when resources permit</option>
                    <option value="deferred">After recording</option>
                    <option value="capture-only">Capture only</option>
                  </select>
                </label>
                <label>
                  Chunk duration{" "}
                  <select
                    className="textInput"
                    value={chunkSeconds}
                    disabled={Boolean(audioCapture.current?.count)}
                    onChange={(e) =>
                      setChunkSeconds(Number(e.target.value) as 2 | 3 | 5)
                    }
                    aria-label="Audio chunk duration"
                  >
                    <option value={2}>2 seconds</option>
                    <option value={3}>3 seconds</option>
                    <option value={5}>5 seconds</option>
                  </select>
                </label>
                <label>
                  Microphone{" "}
                  <select
                    className="textInput"
                    value={microphoneId}
                    onChange={(e) => setMicrophoneId(e.target.value)}
                    aria-label="Microphone"
                  >
                    <option value="">System default</option>
                    {microphones.map((device, index) => (
                      <option key={device.deviceId} value={device.deviceId}>
                        {device.label || `Microphone ${index + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="button"
                  onClick={() => void startAudio("microphone")}
                >
                  Record microphone
                </button>
                <button
                  className="button"
                  disabled={!navigator.userAgent.includes("Windows")}
                  title="Windows system audio captures desktop output from other applications too"
                  onClick={() => void startAudio("system_audio")}
                >
                  Record Windows system audio
                </button>
                {audioCapture.current?.count ? (
                  <>
                    <button
                      className="button"
                      onClick={() => void audioCapture.current?.pause()}
                    >
                      Pause audio
                    </button>
                    <button
                      className="button"
                      onClick={() => void audioCapture.current?.resume()}
                    >
                      Resume audio
                    </button>
                  </>
                ) : null}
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
                    <label>
                      Sample every
                      <select
                        className="textInput"
                        value={captureIntervalMs}
                        onChange={(e) =>
                          setCaptureIntervalMs(Number(e.target.value))
                        }
                        aria-label="Automatic screenshot sampling frequency"
                      >
                        <option value={1000}>1 second</option>
                        <option value={2000}>2 seconds</option>
                        <option value={5000}>5 seconds</option>
                        <option value={10000}>10 seconds</option>
                      </select>
                    </label>
                    <label>
                      Capture sensitivity {captureThreshold}
                      <input
                        type="range"
                        min={20}
                        max={90}
                        step={5}
                        value={captureThreshold}
                        onChange={(e) =>
                          setCaptureThreshold(Number(e.target.value))
                        }
                        aria-label="Screenshot capture threshold"
                      />
                    </label>
                    {screenMonitor.state === "monitoring" ? (
                      <>
                        <button
                          className="button"
                          onClick={() =>
                            void desktop
                              .pauseScreenMonitor()
                              .then(setScreenMonitor)
                          }
                        >
                          Pause screen capture
                        </button>
                        <button
                          className="button"
                          onClick={() =>
                            void desktop
                              .stopScreenMonitor()
                              .then(setScreenMonitor)
                          }
                        >
                          Stop screen capture
                        </button>
                      </>
                    ) : screenMonitor.state === "paused" ? (
                      <>
                        <button
                          className="button primary"
                          onClick={() =>
                            void desktop
                              .resumeScreenMonitor()
                              .then(setScreenMonitor)
                          }
                        >
                          Resume screen capture
                        </button>
                        <button
                          className="button"
                          onClick={() =>
                            void desktop
                              .stopScreenMonitor()
                              .then(setScreenMonitor)
                          }
                        >
                          Stop screen capture
                        </button>
                      </>
                    ) : (
                      <button
                        className="button primary"
                        onClick={() => void startScreenCapture()}
                      >
                        Enable automatic screenshots
                      </button>
                    )}
                    <button className="button" onClick={() => void capture()}>
                      Bookmark screenshot
                    </button>
                  </>
                )}
                <button className="button" onClick={() => void stop()}>
                  Stop session
                </button>
              </div>
              <div className="desktopStatus">
                <strong
                  style={{
                    color: audioCapture.current?.count ? "#d14b4b" : undefined,
                  }}
                >
                  {audioCapture.current?.count
                    ? "● AUDIO RECORDING"
                    : "Audio capture off"}
                </strong>{" "}
                · {Math.floor(recordingElapsed / 60000)}:
                {String(Math.floor(recordingElapsed / 1000) % 60).padStart(
                  2,
                  "0",
                )}{" "}
                · microphone {Math.round(audioLevels.microphone * 100)}% ·
                system {Math.round(audioLevels.system_audio * 100)}% ·{" "}
                {audioRefs.length} saved audio chunks
                {screenMonitor.state !== "idle" && (
                  <span className="screenCaptureIndicator">
                    {" "}
                    · {screenMonitor.state.replaceAll("-", " ")}
                    {screenMonitor.source
                      ? ` · ${screenMonitor.source.name}`
                      : ""}
                    {` · ${screenMonitor.capturesInSession} candidates`}
                  </span>
                )}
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
                        {event.type.startsWith("audio.")
                          ? "Local audio · artifact "
                          : "Local screenshot · artifact "}
                        {event.artifactId.slice(0, 8)}
                      </span>
                    )}
                  </article>
                ))}
              </div>
            </>
          )}
          <div className="desktopStatus">
            Local transcription:{" "}
            {audioRuntime?.available
              ? `available · ${audioRuntime.model ?? "configured model"}`
              : (audioRuntime?.detail ?? "checking runtime…")}
          </div>
          <div className="desktopStatus">
            Local OCR: {visualRuntime?.available ? "available" : "unavailable"}
            {visualRuntime?.detail ? ` · ${visualRuntime.detail}` : ""}
          </div>
          {visualJobs.length > 0 && (
            <div className="timelineList">
              {visualJobs.map((job) => (
                <article className="timelineEvent" key={job.id}>
                  <strong>Screenshot OCR {job.status}</strong>
                  {job.error && <small>{job.error}</small>}
                  {(job.status === "failed" || job.status === "deferred") && (
                    <button
                      className="button"
                      onClick={() =>
                        void desktop.retryOcr(job.id).then(refreshVisualSession)
                      }
                    >
                      Retry OCR
                    </button>
                  )}
                  {(job.status === "queued" || job.status === "running") && (
                    <button
                      className="button"
                      onClick={() =>
                        void desktop
                          .cancelOcr(job.id)
                          .then(refreshVisualSession)
                      }
                    >
                      Cancel OCR
                    </button>
                  )}
                </article>
              ))}
            </div>
          )}
          {visualEvidence.length > 0 && (
            <div className="visualEvidenceList">
              <h3>Significant screenshots</h3>
              {visualEvidence.map((item) => (
                <article className="timelineEvent visualEvidence" key={item.id}>
                  <div className="visualEvidenceHeading">
                    <strong>
                      {item.source.windowTitle ?? item.source.sourceName}
                    </strong>
                    <span>
                      {item.significanceScore}/100 · {item.processingStatus}
                    </span>
                  </div>
                  <small>
                    {item.captureReason.replaceAll("_", " ")} ·{" "}
                    {item.sessionOffsetMs} ms · {item.repositoryMatches.length}{" "}
                    repository candidates
                  </small>
                  <button
                    className="button"
                    onClick={() => void viewScreenshot(item)}
                  >
                    View screenshot
                  </button>
                  {screenshotPreview?.evidenceId === item.id && (
                    <img
                      className="screenshotPreview"
                      src={screenshotPreview.url}
                      alt={`Captured screen: ${item.source.sourceName}`}
                    />
                  )}
                  {item.extractedText && (
                    <details>
                      <summary>Extracted screen text</summary>
                      <p className="visualExtractedText">
                        {item.extractedText}
                      </p>
                    </details>
                  )}
                  {item.repositoryMatches.length > 0 && (
                    <ul className="visualMatches">
                      {item.repositoryMatches.map((match) => (
                        <li key={match.id}>
                          <strong>{match.relativePath}</strong>
                          {match.symbolName ? ` · ${match.symbolName}` : ""}
                          {match.startLine ? ` · line ${match.startLine}` : ""}
                          <small>
                            {`Snapshot ${match.snapshotId.slice(0, 8)} · ${Math.round(match.retrievalScore * 100)} retrieval score · inferred from OCR text`}
                          </small>
                          <button
                            className="button"
                            onClick={() =>
                              void desktop
                                .openVisualMatch(match)
                                .catch((error: unknown) =>
                                  setError(
                                    error instanceof Error
                                      ? error.message
                                      : "The indexed source file could not be opened.",
                                  ),
                                )
                            }
                          >
                            Open indexed file
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
            </div>
          )}
          {session.status !== "recording" &&
            audioRefs.length > 0 &&
            audioJobs.length === 0 && (
              <button
                className="button"
                onClick={() =>
                  void queueTranscription(
                    audioRefs,
                    "deferred",
                    session.id,
                  ).catch((e) =>
                    setError(
                      e instanceof Error
                        ? e.message
                        : "Could not queue transcription.",
                    ),
                  )
                }
              >
                Queue saved audio for transcription
              </button>
            )}
          <div className="timelineList">
            {audioJobs.map((job) => (
              <article className="timelineEvent" key={job.id}>
                <strong>Transcription {job.status}</strong>
                <small>
                  {Math.round(job.progress * 100)}%
                  {job.error ? ` · ${job.error}` : ""}
                </small>
                {(job.status === "failed" || job.status === "deferred") && (
                  <button
                    className="button"
                    onClick={() =>
                      void desktop
                        .retryTranscription(job.id)
                        .then(
                          () =>
                            session &&
                            desktop
                              .getTranscriptionSession(session.id)
                              .then((data) =>
                                setAudioJobs(data.jobs as typeof audioJobs),
                              ),
                        )
                    }
                  >
                    Retry
                  </button>
                )}
              </article>
            ))}
          </div>
          <div className="timelineList">
            {transcripts.map((item) => (
              <article className="timelineEvent" key={item.id}>
                <strong>
                  {new Date(
                    Date.parse(session.startedAt) + item.startOffsetMs,
                  ).toLocaleTimeString()}{" "}
                  · {item.model.provider}
                </strong>
                <span>
                  {transcriptRevisions
                    .filter((revision) => revision.segmentId === item.id)
                    .at(-1)?.text ?? item.text}
                </span>
                <div className="captureControls">
                  <button
                    className="button"
                    onClick={() => void playAudio(item.artifactId)}
                  >
                    Play audio chunk
                  </button>
                  <button
                    className="button"
                    onClick={() => void correctTranscript(item)}
                  >
                    Correct transcript
                  </button>
                </div>
              </article>
            ))}
          </div>
          {session.status !== "recording" && (
            <button
              className="button"
              onClick={() =>
                void desktop
                  .deleteSession(session.id)
                  .then((deleted) => {
                    if (deleted) {
                      setSession(null);
                      setEvents([]);
                      setAudioRefs([]);
                      audioRefsRef.current = [];
                      setAudioJobs([]);
                      setTranscripts([]);
                      setTranscriptRevisions([]);
                    }
                  })
                  .catch((e) =>
                    setError(
                      e instanceof Error
                        ? e.message
                        : "Could not delete session.",
                    ),
                  )
              }
            >
              Delete session and local audio
            </button>
          )}
          <label>
            Keep local artifacts{" "}
            <select
              className="textInput"
              value={retentionDays}
              onChange={(e) => {
                const days = Number(e.target.value);
                setRetentionDays(days);
                void desktop
                  .setSessionRetention(session.id, days)
                  .catch((err) =>
                    setError(
                      err instanceof Error
                        ? err.message
                        : "Could not update retention.",
                    ),
                  );
              }}
              aria-label="Artifact retention"
            >
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={0}>Keep until deleted</option>
            </select>
          </label>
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
