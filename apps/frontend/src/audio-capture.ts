import { encodeWavChunk, isSilent } from "./audio-processing";

export type AudioRef = {
  artifactId: string;
  trackId: string;
  source: "microphone" | "system_audio";
  startOffsetMs: number;
  endOffsetMs: number;
};
type Source = "microphone" | "system_audio";
type WorkletMessage =
  | { type: "meter"; peak: number }
  | {
      type: "samples";
      samples: ArrayBuffer;
      startSample: number;
      gapSamples: number;
      peak: number;
    }
  | { type: "flush-complete"; droppedSamples: number };
type Track = {
  id: string;
  source: Source;
  stream: MediaStream;
  context: AudioContext;
  processor: AudioWorkletNode;
  node: MediaStreamAudioSourceNode;
  mute: GainNode;
  samples: Int16Array;
  cursor: number;
  chunkStartSample: number;
  nextSample: number;
  sequence: number;
  tail: Promise<void>;
  closing: boolean;
  startedOffsetMs: number;
  flushComplete?: () => void;
};
type Bridge = NonNullable<Window["omiDesktop"]>;
const TARGET_RATE = 16_000;

/** AudioWorklet-backed capture with bounded renderer, IPC and persistence queues. */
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
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    try {
      if (!(await this.desktop.requestAudioConsent(source))) return;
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
            "System audio capture is unavailable in this runtime.",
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

      context = new AudioContext({ latencyHint: "interactive" });
      const workletUrl = new URL(
        "/audio-worklet-processor.js",
        window.location.href,
      );
      await context.audioWorklet.addModule(workletUrl.href);
      const id = crypto.randomUUID();
      const node = context.createMediaStreamSource(stream);
      const processor = new AudioWorkletNode(context, "omi-audio-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        processorOptions: {
          targetRate: TARGET_RATE,
          batchSamples: TARGET_RATE,
        },
      });
      const mute = context.createGain();
      mute.gain.value = 0;
      const track: Track = {
        id,
        source,
        stream,
        context,
        processor,
        node,
        mute,
        samples: new Int16Array(TARGET_RATE * this.chunkDurationSeconds),
        cursor: 0,
        chunkStartSample: 0,
        nextSample: 0,
        sequence: 0,
        tail: Promise.resolve(),
        closing: false,
        startedOffsetMs: Math.max(
          0,
          Date.now() - Date.parse(this.sessionStartedAt),
        ),
      };
      processor.port.onmessage = (event: MessageEvent<WorkletMessage>) =>
        this.onWorkletMessage(track, event.data);
      processor.addEventListener("processorerror", () => {
        this.onError(
          "Audio processing stopped unexpectedly. Saved chunks are preserved.",
        );
        void this.stopTrack(track, "failed");
      });
      node.connect(processor);
      processor.connect(mute);
      mute.connect(context.destination);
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
      await this.lifecycle(track, "started");
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      await context?.close().catch(() => undefined);
      const message =
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Microphone or system audio permission was denied."
          : error instanceof Error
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
    for (const track of this.tracks) {
      await this.flushWorklet(track);
      await track.tail;
      await track.context.suspend();
      await this.lifecycle(track, "paused");
    }
  }
  async resume() {
    for (const track of this.tracks) {
      await track.context.resume();
      await this.lifecycle(track, "resumed");
    }
  }
  async stop() {
    for (const track of [...this.tracks])
      await this.stopTrack(track, "stopped");
    await Promise.all(this.tracks.map((track) => track.tail));
    await this.desktop.setAudioActive(false);
  }
  async stopSource(source: Source) {
    for (const track of [...this.tracks]) {
      if (track.source === source) await this.stopTrack(track, "stopped");
    }
  }
  private onWorkletMessage(track: Track, message: WorkletMessage) {
    if (message.type === "meter") {
      const now = Date.now();
      if (now - this.lastMeter > 150) {
        this.lastMeter = now;
        this.onMeter(track.source, Math.min(1, Math.max(0, message.peak)));
      }
      return;
    }
    if (message.type === "flush-complete") {
      if (message.droppedSamples) {
        track.tail = track.tail.then(() =>
          this.recordGap(track, message.droppedSamples, track.nextSample),
        );
      }
      track.flushComplete?.();
      track.flushComplete = undefined;
      return;
    }
    const samples = new Int16Array(message.samples);
    track.tail = track.tail
      .then(async () => {
        if (message.startSample > track.nextSample) {
          await this.flushPartial(track, track.nextSample);
          await this.recordGap(
            track,
            message.startSample - track.nextSample,
            track.nextSample,
          );
        }
        if (message.gapSamples > 0 && message.startSample <= track.nextSample)
          await this.recordGap(track, message.gapSamples, track.nextSample);
        if (message.startSample < track.nextSample) {
          const overlap = track.nextSample - message.startSample;
          if (overlap >= samples.length) return;
          await this.appendSamples(
            track,
            samples.subarray(overlap),
            message.startSample + overlap,
          );
        } else await this.appendSamples(track, samples, message.startSample);
        track.nextSample = Math.max(
          track.nextSample,
          message.startSample + samples.length,
        );
      })
      .catch((error) => {
        this.onError(
          error instanceof Error
            ? error.message
            : "Audio samples could not be saved.",
        );
        void this.stopTrack(track, "failed");
      })
      .finally(() => track.processor.port.postMessage({ type: "ack" }));
  }
  private async appendSamples(
    track: Track,
    samples: Int16Array,
    startSample: number,
  ) {
    let offset = 0;
    while (offset < samples.length) {
      if (!track.cursor) track.chunkStartSample = startSample + offset;
      const count = Math.min(
        track.samples.length - track.cursor,
        samples.length - offset,
      );
      track.samples.set(samples.subarray(offset, offset + count), track.cursor);
      track.cursor += count;
      offset += count;
      if (track.cursor === track.samples.length) {
        const completed = track.samples;
        const chunkStart = track.chunkStartSample;
        track.samples = new Int16Array(TARGET_RATE * this.chunkDurationSeconds);
        track.cursor = 0;
        await this.persist(track, completed, chunkStart);
      }
    }
  }
  private async flushPartial(track: Track, _nextSample: number) {
    if (!track.cursor) return;
    const samples = track.samples.slice(0, track.cursor);
    const start = track.chunkStartSample;
    track.cursor = 0;
    track.samples = new Int16Array(TARGET_RATE * this.chunkDurationSeconds);
    await this.persist(track, samples, start);
  }
  private async persist(
    track: Track,
    samples: Int16Array,
    startSample: number,
  ) {
    if (!samples.length) return;
    const startOffsetMs = Math.round(
        track.startedOffsetMs + (startSample * 1000) / TARGET_RATE,
      ),
      endOffsetMs = Math.round(
        track.startedOffsetMs +
          ((startSample + samples.length) * 1000) / TARGET_RATE,
      ),
      sequence = track.sequence++,
      bytes = encodeWavChunk(samples),
      silent = isSilent(samples);
    const saved = await this.desktop.persistAudioChunk({
      sessionId: this.sessionId,
      source: track.source,
      trackId: track.id,
      sequence,
      startOffsetMs,
      endOffsetMs,
      bytes,
      silent,
    });
    const ref: AudioRef = {
      artifactId: saved.artifactId,
      trackId: track.id,
      source: track.source,
      startOffsetMs,
      endOffsetMs,
    };
    this.chunks.push(ref);
    this.onChunk(ref);
  }
  private async recordGap(track: Track, samples: number, atSample: number) {
    if (samples <= 0) return;
    await this.desktop.recordAudioLifecycle({
      sessionId: this.sessionId,
      event: "discontinuity",
      trackId: track.id,
      source: track.source,
      offsetMs: Math.round(
        track.startedOffsetMs + (atSample * 1000) / TARGET_RATE,
      ),
      gapDurationMs: Math.round((samples * 1000) / TARGET_RATE),
      message:
        "Audio samples were dropped because capture backpressure reached its bound.",
    });
    this.onError(
      "Audio capture reported a short gap; later audio will continue.",
    );
  }
  private async flushWorklet(track: Track) {
    await new Promise<void>((resolve) => {
      const timeout = window.setTimeout(resolve, 2500);
      track.flushComplete = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      track.processor.port.postMessage({ type: "flush" });
    });
  }
  private async lifecycle(
    track: Track,
    event: "started" | "paused" | "resumed" | "stopped" | "failed",
  ) {
    await this.desktop.recordAudioLifecycle({
      sessionId: this.sessionId,
      event,
      trackId: track.id,
      source: track.source,
      offsetMs: Math.max(0, Date.now() - Date.parse(this.sessionStartedAt)),
    });
  }
  private async stopTrack(track: Track, event: "stopped" | "failed") {
    if (track.closing) return;
    track.closing = true;
    await this.flushWorklet(track);
    await track.tail.catch(() => undefined);
    await this.flushPartial(track, track.nextSample).catch((error) =>
      this.onError(
        error instanceof Error ? error.message : "Audio flush failed.",
      ),
    );
    track.processor.port.onmessage = null;
    try {
      track.node.disconnect();
      track.processor.disconnect();
      track.mute.disconnect();
    } catch {}
    track.stream.getTracks().forEach((item) => item.stop());
    await track.context.close().catch(() => undefined);
    await this.lifecycle(track, event).catch(() => undefined);
    this.tracks = this.tracks.filter((item) => item !== track);
    await this.desktop
      .setAudioActive(this.tracks.length > 0)
      .catch(() => undefined);
    this.onMeter(track.source, 0);
  }
}
