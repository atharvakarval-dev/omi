import { describe, expect, it } from "vitest";
import {
  differenceHash,
  extractVisualEntities,
  hammingDistance,
  scoreScreenshot,
  textDifferencePercent,
  visualDifferencePercent,
} from "./significance";

describe("visual significance", () => {
  it("hashes low-resolution grayscale frames and measures visual distance", () => {
    const left = new Uint8Array(72).fill(10);
    const right = new Uint8Array(72).fill(10);
    for (let row = 0; row < 8; row++)
      for (let column = 0; column < 4; column++) right[row * 9 + column] = 240;
    const leftHash = differenceHash(left);
    const rightHash = differenceHash(right);
    expect(leftHash).toMatch(/^[a-f\d]{16}$/);
    expect(hammingDistance(leftHash, rightHash)).toBeGreaterThan(0);
    expect(visualDifferencePercent(leftHash, rightHash)).toBeGreaterThan(0);
  });

  it("scores text and context signals, and lets bookmarks override thresholds", () => {
    const result = scoreScreenshot({
      visualDifference: 65,
      textDifference: 40,
      activeIdeFileChanged: true,
      threshold: 55,
    });
    expect(result.score).toBeGreaterThanOrEqual(55);
    expect(result.shouldCapture).toBe(true);
    expect(
      scoreScreenshot({ visualDifference: 0, manualBookmark: true }).score,
    ).toBe(100);
  });

  it("detects changed OCR words and extracts bounded UI labels", () => {
    expect(
      textDifferencePercent("Clients Add Client", "Clients Export CSV"),
    ).toBeGreaterThan(0);
    expect(
      extractVisualEntities("Client Management\nAdd Client\nA").slice(0, 2),
    ).toEqual(["Client Management", "Add Client"]);
  });
});
