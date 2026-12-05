import {
  encodeWavChunk,
  isSilent,
  resampleToMono16k,
} from "./audio-processing";

export type AudioRef = {
  artifactId: string;
  trackId: string;
  source: "microphone" | "system_audio";
  startOffsetMs: number;
  endOffsetMs: number;
};
type Source = "microphone" | "system_audio";
type Track = {
  id: string;
  source: Source;
  stream: MediaStream;
  context: AudioContext;
  processor: ScriptProcessorNode;
  node: MediaStreamAudioSourceNode;
  mute: GainNode;
  samples: Int16Array;
  cursor: number;
  sequence: number;
  pending: number;
  tail: Promise<void>;
  closing: boolean;
};
type Bridge = NonNullable<Window["omiDesktop"]>;

/** Bounded, chunk-at-a-time capture coordinator. */
export class AudioCapture {
  private tracks: Track[] = [];
  private lastMeter = 0;
  readonly chunks: AudioRef[] = [];
  constructor(
    private readonly desktop: Bridge,
    private readonly sessionId: string,
    private readonly sessionStartedAt: string,
    private readonly chunkDurationSeconds: 2 | 3 | 5,
    private readonly onChunk: (ref: AudioRef) => void,
    private readonly onMeter: (source: Source, value: number) => void,
    private readonly onError: (message: string) => void,
  ) {}
  active(source: Source) {
    return this.tracks.some((t) => t.source === source);
  }
  get count() {
    return this.tracks.length;
  }
  async start(source: Source, deviceId = ""): Promise<void> {
    if (this.active(source)) return;
    try {
      if (!(await this.desktop.requestAudioConsent(source))) return;
      let stream: MediaStream;
      if (source === "microphone")
        stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId
            ? { deviceId: { exact: deviceId }, channelCount: { ideal: 1 } }
            : { channelCount: { ideal: 1 } },
          video: false,
        });
      else {
        if (!navigator.mediaDevices.getDisplayMedia)
          throw new Error(
            "System audio capture is unavailable in this desktop runtime.",
          );
        stream = await navigator.mediaDevices.getDisplayMedia({
          audio: true,
          video: true,
        });
        stream.getVideoTracks().forEach((track) => track.stop());
        if (!stream.getAudioTracks().length)
          throw new Error(
            "Windows did not provide system audio. Microphone-only recording remains available.",
          );
      }
      const id = crypto.randomUUID(),
        context = new AudioContext(),
        node = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(
          4096,
          Math.max(
            1,
            stream.getAudioTracks()[0]?.getSettings().channelCount ?? 1,
          ),
          1,
        ),
        mute = context.createGain();
      mute.gain.value = 0;
      const track: Track = {
        id,
        source,
        stream,
        context,
        processor,
        node,
        mute,
        samples: new Int16Array(16_000 * this.chunkDurationSeconds),
        cursor: 0,
        sequence: 0,
        pending: 0,
        tail: Promise.resolve(),
        closing: false,
      };
      node.connect(processor);
      processor.connect(mute);
      mute.connect(context.destination);
      processor.onaudioprocess = (event) => this.onAudio(track, event);
      stream.getAudioTracks()[0]?.addEventListener(
        "ended",
        () => {
          if (!track.closing) {
            this.onError(
              `${source === "microphone" ? "Microphone" : "System audio"} disconnected. Saved chunks are preserved.`,
            );
            void this.stopTrack(track, "failed");
          }
        },
        { once: true },
      );
      this.tracks.push(track);
      await context.resume();
      await this.desktop.setAudioActive(true);
      await this.desktop.recordAudioLifecycle({
        sessionId: this.sessionId,
        event: "started",
        trackId: id,
        source,
        offsetMs: Date.now() - Date.parse(this.sessionStartedAt),
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Audio capture could not start.";
      this.onError(message);
      await this.desktop
        .recordAudioLifecycle({
          sessionId: this.sessionId,
          event: "failed",
          source,
          message,
        })
        .catch(() => undefined);
    }
  }
  async pause() {
    for (const t of this.tracks) {
      await t.context.suspend();
      await this.desktop.recordAudioLifecycle({
        sessionId: this.sessionId,
        event: "paused",
        trackId: t.id,
        source: t.source,
        offsetMs: Date.now() - Date.parse(this.sessionStartedAt),
      });
    }
  }
  async resume() {
    for (const t of this.tracks) {
      await t.context.resume();
      await this.desktop.recordAudioLifecycle({
        sessionId: this.sessionId,
        event: "resumed",
        trackId: t.id,
        source: t.source,
        offsetMs: Date.now() - Date.parse(this.sessionStartedAt),
      });
    }
  }
  async stop() {
    for (const t of [...this.tracks]) await this.stopTrack(t, "stopped");
    await Promise.all(this.tracks.map((t) => t.tail));
    await this.desktop.setAudioActive(false);
  }
  private onAudio(track: Track, event: AudioProcessingEvent) {
    const channels = Array.from(
      { length: event.inputBuffer.numberOfChannels },
      (_, i) => event.inputBuffer.getChannelData(i),
    );
    const converted = resampleToMono16k(channels, event.inputBuffer.sampleRate);
    let offset = 0;
    while (offset < converted.length) {
      const count = Math.min(
        track.samples.length - track.cursor,
        converted.length - offset,
      );
      track.samples.set(
        converted.subarray(offset, offset + count),
        track.cursor,
      );
      track.cursor += count;
      offset += count;
      if (track.cursor === track.samples.length) {
        const full = track.samples;
        track.samples = new Int16Array(16_000 * this.chunkDurationSeconds);
        track.cursor = 0;
        this.persist(
          track,
          full,
          Date.now() - Date.parse(this.sessionStartedAt),
        );
      }
    }
    const now = Date.now();
    if (now - this.lastMeter > 150) {
      this.lastMeter = now;
      let peak = 0;
      for (const channel of channels)
        for (let i = 0; i < channel.length; i++)
          peak = Math.max(peak, Math.abs(channel[i] ?? 0));
      this.onMeter(track.source, Math.min(1, peak));
    }
  }
  private persist(track: Track, samples: Int16Array, endOffsetMs: number) {
    if (!samples.length) return;
    if (track.pending >= 4) {
      this.onError(
        "Audio storage fell behind. Capture stopped to protect the recording.",
      );
      void this.stopTrack(track, "failed");
      return;
    }
    const end = Math.max(0, endOffsetMs),
      start = Math.max(0, end - Math.round(samples.length / 16)),
      sequence = track.sequence++,
      bytes = encodeWavChunk(samples),
      silent = isSilent(samples);
    track.pending++;
    track.tail = track.tail
      .then(async () => {
        const saved = await this.desktop.persistAudioChunk({
          sessionId: this.sessionId,
          source: track.source,
          trackId: track.id,
          sequence,
          startOffsetMs: start,
          endOffsetMs: end,
          bytes,
          silent,
        });
        const ref: AudioRef = {
          artifactId: saved.artifactId,
          trackId: track.id,
          source: track.source,
          startOffsetMs: start,
          endOffsetMs: end,
        };
        this.chunks.push(ref);
        this.onChunk(ref);
      })
      .catch((error) => {
        this.onError(
          error instanceof Error
            ? error.message
            : "Audio chunk could not be saved.",
        );
        void this.stopTrack(track, "failed");
      })
      .finally(() => {
        track.pending--;
      });
  }
  private async stopTrack(track: Track, event: "stopped" | "failed") {
    if (track.closing) return;
    track.closing = true;
    if (track.cursor)
      this.persist(
        track,
        track.samples.slice(0, track.cursor),
        Date.now() - Date.parse(this.sessionStartedAt),
      );
    track.processor.onaudioprocess = null;
    try {
      track.node.disconnect();
      track.processor.disconnect();
      track.mute.disconnect();
    } catch {}
    track.stream.getTracks().forEach((item) => item.stop());
    await track.context.close().catch(() => undefined);
    await track.tail.catch(() => undefined);
    await this.desktop
      .recordAudioLifecycle({
        sessionId: this.sessionId,
        event,
        trackId: track.id,
        source: track.source,
        offsetMs: Date.now() - Date.parse(this.sessionStartedAt),
      })
      .catch(() => undefined);
    this.tracks = this.tracks.filter((item) => item !== track);
    await this.desktop
      .setAudioActive(this.tracks.length > 0)
      .catch(() => undefined);
    this.onMeter(track.source, 0);
  }
}
