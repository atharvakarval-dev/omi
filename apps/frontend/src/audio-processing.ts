/** Convert channel audio to 16 kHz mono PCM without retaining meeting-sized buffers. */
export function resampleToMono16k(
  channels: readonly Float32Array[],
  inputRate: number,
): Int16Array {
  if (!channels.length || !Number.isFinite(inputRate) || inputRate < 8_000)
    return new Int16Array();
  const length = Math.min(...channels.map((channel) => channel.length));
  const ratio = inputRate / 16_000;
  const output = new Int16Array(Math.floor(length / ratio));
  for (let i = 0; i < output.length; i++) {
    const from = Math.floor(i * ratio);
    const to = Math.min(
      length,
      Math.max(from + 1, Math.floor((i + 1) * ratio)),
    );
    let sample = 0;
    for (const channel of channels) {
      let total = 0;
      for (let j = from; j < to; j++) total += channel[j] ?? 0;
      sample += total / Math.max(1, to - from);
    }
    const value = Math.max(-1, Math.min(1, sample / channels.length));
    output[i] =
      value < 0 ? Math.round(value * 32768) : Math.round(value * 32767);
  }
  return output;
}

/** Create a bounded WAV chunk with a unique legal JUNK chunk so repeated silence remains independently addressable. */
export function encodeWavChunk(samples: Int16Array): Uint8Array {
  const dataBytes = samples.byteLength;
  const result = new Uint8Array(68 + dataBytes);
  const view = new DataView(result.buffer);
  const put = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++)
      result[offset + i] = value.charCodeAt(i);
  };
  put(0, "RIFF");
  view.setUint32(4, result.length - 8, true);
  put(8, "WAVE");
  put(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, "JUNK");
  view.setUint32(40, 16, true);
  crypto.getRandomValues(result.subarray(44, 60));
  put(60, "data");
  view.setUint32(64, dataBytes, true);
  result.set(new Uint8Array(samples.buffer, samples.byteOffset, dataBytes), 68);
  return result;
}

export function isSilent(samples: Int16Array, threshold = 120): boolean {
  for (const sample of samples) if (Math.abs(sample) > threshold) return false;
  return true;
}
