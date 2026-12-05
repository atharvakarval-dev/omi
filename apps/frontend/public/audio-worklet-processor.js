const MAX_IN_FLIGHT_BATCHES = 4;

class OmiAudioCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const processorOptions = options.processorOptions ?? {};
    this.targetRate = Math.max(8_000, processorOptions.targetRate ?? 16_000);
    this.batchSamples = Math.max(
      1_024,
      processorOptions.batchSamples ?? 16_000,
    );
    this.samples = new Int16Array(this.batchSamples);
    this.length = 0;
    this.phase = 0;
    this.sampleIndex = 0;
    this.droppedSamples = 0;
    this.inFlight = 0;
    this.peak = 0;
    this.meterFrames = 0;
    this.port.onmessage = (event) => {
      if (event.data?.type === "ack") {
        this.inFlight = Math.max(0, this.inFlight - 1);
      } else if (event.data?.type === "flush") {
        this.emitSamples(true);
        this.port.postMessage({
          type: "flush-complete",
          droppedSamples: this.droppedSamples,
        });
        this.droppedSamples = 0;
      }
    };
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length) return true;
    const frames = channels[0].length;
    for (let frame = 0; frame < frames; frame++) {
      let mono = 0;
      for (let channel = 0; channel < channels.length; channel++) {
        const value = channels[channel][frame] ?? 0;
        mono += value;
        this.peak = Math.max(this.peak, Math.abs(value));
      }
      mono /= channels.length;
      this.phase += this.targetRate;
      if (this.phase >= sampleRate) {
        this.phase -= sampleRate;
        const bounded = Math.max(-1, Math.min(1, mono));
        this.samples[this.length++] =
          bounded < 0
            ? Math.round(bounded * 32_768)
            : Math.round(bounded * 32_767);
        if (this.length === this.samples.length) this.emitSamples(false);
      }
    }
    if (++this.meterFrames >= 24) {
      this.port.postMessage({ type: "meter", peak: this.peak });
      this.peak = 0;
      this.meterFrames = 0;
    }
    return true;
  }

  emitSamples(partial) {
    const count = this.length;
    if (!count) return;
    if (this.inFlight >= MAX_IN_FLIGHT_BATCHES) {
      this.sampleIndex += count;
      this.droppedSamples += count;
      this.length = 0;
      return;
    }
    const batch =
      count === this.samples.length
        ? this.samples
        : this.samples.slice(0, count);
    const startSample = this.sampleIndex;
    const gapSamples = this.droppedSamples;
    this.sampleIndex += count;
    this.droppedSamples = 0;
    this.inFlight++;
    this.length = 0;
    if (batch === this.samples)
      this.samples = new Int16Array(this.batchSamples);
    this.port.postMessage(
      {
        type: "samples",
        samples: batch.buffer,
        startSample,
        gapSamples,
        partial,
      },
      [batch.buffer],
    );
  }
}

registerProcessor("omi-audio-capture", OmiAudioCaptureProcessor);
