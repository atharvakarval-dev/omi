import { describe, expect, it } from "vitest";
import {
  encodeWavChunk,
  isSilent,
  resampleToMono16k,
} from "./audio-processing";

describe("bounded audio preprocessing", () => {
  it("downmixes stereo and resamples to the canonical rate", () => {
    const left = new Float32Array(48_000).fill(0.5);
    const right = new Float32Array(48_000).fill(-0.5);
    const result = resampleToMono16k([left, right], 48_000);
    expect(result).toHaveLength(16_000);
    expect(result.every((value) => value === 0)).toBe(true);
  });
  it("emits a valid mono 16 kHz WAV and detects silence", () => {
    const samples = new Int16Array(48_000);
    const wav = encodeWavChunk(samples);
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...wav.subarray(8, 12))).toBe("WAVE");
    expect(new DataView(wav.buffer).getUint32(24, true)).toBe(16_000);
    expect(isSilent(samples)).toBe(true);
    expect(encodeWavChunk(samples)).not.toEqual(wav);
  });
});
