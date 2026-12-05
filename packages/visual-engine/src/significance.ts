import type {
  ScreenshotCaptureReason,
  ScreenshotSignificance,
} from "@omi/contracts";

export interface SignificanceSignals {
  readonly visualDifference: number;
  readonly textDifference?: number;
  readonly applicationOrWindowChanged?: boolean;
  readonly activeIdeFileChanged?: boolean;
  readonly manualBookmark?: boolean;
  readonly threshold?: number;
}

/** Hash a 9x8 grayscale thumbnail using difference hash. */
export function differenceHash(grayPixels: Uint8Array): string {
  if (grayPixels.length !== 72)
    throw new Error("A difference hash requires exactly 72 grayscale pixels.");
  let bits = 0n;
  for (let row = 0; row < 8; row++)
    for (let column = 0; column < 8; column++) {
      const left = grayPixels[row * 9 + column] ?? 0;
      const right = grayPixels[row * 9 + column + 1] ?? 0;
      bits = (bits << 1n) | (left > right ? 1n : 0n);
    }
  return bits.toString(16).padStart(16, "0");
}

export function differenceHashFromBgra(
  bitmap: Uint8Array,
  width = 9,
  height = 8,
): string {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 9 ||
    height < 8 ||
    bitmap.length < width * height * 4
  )
    throw new Error("The resized frame bitmap is too small.");
  const gray = new Uint8Array(72);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 9; x++) {
      const sourceX = Math.min(width - 1, Math.floor((x * width) / 9));
      const sourceY = Math.min(height - 1, Math.floor((y * height) / 8));
      const index = (sourceY * width + sourceX) * 4;
      const blue = bitmap[index] ?? 0;
      const green = bitmap[index + 1] ?? 0;
      const red = bitmap[index + 2] ?? 0;
      gray[y * 9 + x] = Math.round(
        (red * 299 + green * 587 + blue * 114) / 1000,
      );
    }
  return differenceHash(gray);
}

export function hammingDistance(left: string, right: string): number {
  if (!/^[a-f\d]{16}$/i.test(left) || !/^[a-f\d]{16}$/i.test(right))
    throw new Error("Difference hashes must contain 16 hexadecimal digits.");
  let bits = BigInt(`0x${left}`) ^ BigInt(`0x${right}`);
  let count = 0;
  while (bits) {
    bits &= bits - 1n;
    count++;
  }
  return count;
}

export function visualDifferencePercent(left: string, right: string): number {
  return Math.round((hammingDistance(left, right) / 64) * 100);
}

export function scoreScreenshot(
  input: SignificanceSignals,
): ScreenshotSignificance {
  const visualDifference = clampPercent(input.visualDifference);
  const textDifference = clampPercent(input.textDifference ?? 0);
  const applicationOrWindowChanged = input.applicationOrWindowChanged === true;
  const activeIdeFileChanged = input.activeIdeFileChanged === true;
  const manualBookmark = input.manualBookmark === true;
  const threshold = Math.round(
    Math.max(0, Math.min(100, input.threshold ?? 55)),
  );
  const score = manualBookmark
    ? 100
    : Math.max(
        0,
        Math.min(
          100,
          Math.round(
            visualDifference * 0.65 +
              textDifference * 0.4 +
              (applicationOrWindowChanged ? 25 : 0) +
              (activeIdeFileChanged ? 15 : 0),
          ),
        ),
      );
  const reasons = [
    manualBookmark && "manual",
    applicationOrWindowChanged && "window_change",
    activeIdeFileChanged && "ide_change",
    (visualDifference > 0 || textDifference > 0) && "visual_change",
  ].filter(Boolean) as ScreenshotCaptureReason[];
  const reason: ScreenshotCaptureReason =
    reasons.length > 1 ? "combined" : (reasons[0] ?? "visual_change");
  return {
    visualDifference,
    textDifference,
    applicationOrWindowChanged,
    activeIdeFileChanged,
    manualBookmark,
    score,
    threshold,
    shouldCapture: manualBookmark || score >= threshold,
    reason,
  };
}

export function textDifferencePercent(
  previous: string,
  current: string,
): number {
  const left = new Set(normalizeWords(previous));
  const right = new Set(normalizeWords(current));
  if (!left.size && !right.size) return 0;
  const union = new Set([...left, ...right]);
  let intersection = 0;
  for (const word of left) if (right.has(word)) intersection++;
  return Math.round(((union.size - intersection) / union.size) * 100);
}

export function extractVisualEntities(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length >= 3 && line.length <= 120);
  const identifiers =
    text.match(
      /\b(?:[A-Za-z_$][\w$.-]{2,}|[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3})\b/g,
    ) ?? [];
  return [...new Set([...lines, ...identifiers])].slice(0, 200);
}

function normalizeWords(value: string): string[] {
  return (
    value
      .toLocaleLowerCase()
      .match(/[\p{L}\p{N}_$.-]{3,}/gu)
      ?.slice(0, 20_000) ?? []
  );
}
function clampPercent(value: number): number {
  return Math.round(
    Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0)),
  );
}
