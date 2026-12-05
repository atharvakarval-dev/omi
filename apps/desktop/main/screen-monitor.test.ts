import { describe, expect, it, vi } from "vitest";
import { ScreenMonitor, type ScreenFrame } from "./screen-monitor";

function frame(id: string, name: string, pixels: number[]): ScreenFrame {
  const bitmap = Uint8Array.from(
    pixels.flatMap((value) => [value, value, value, 255]),
  );
  return {
    id,
    name,
    kind: id.startsWith("screen:") ? "screen" : "window",
    image: {
      isEmpty: () => false,
      toPNG: () => Uint8Array.from([1, 2, 3]),
      toBitmap: () => bitmap,
      getSize: () => ({ width: 9, height: 8 }),
    },
  };
}

function pixels(value: number): number[] {
  return Array.from({ length: 72 }, () => value);
}

function configuration() {
  return {
    sourceId: "screen:primary",
    sampleIntervalMs: 30_000,
    significanceThreshold: 0,
    minimumVisualDifference: 1,
    cooldownMs: 5_000,
    maxScreenshotsPerSession: 10,
  };
}

describe("ScreenMonitor", () => {
  it("samples only the selected source and saves changed frames with evidence", async () => {
    const readSource = vi
      .fn()
      .mockResolvedValueOnce(frame("screen:primary", "Display 1", pixels(10)))
      .mockResolvedValueOnce(
        frame("screen:primary", "Display 1", [
          ...Array.from({ length: 72 }, (_, index) =>
            index % 9 < 4 ? 240 : 10,
          ),
        ]),
      )
      .mockResolvedValueOnce(
        frame("screen:primary", "Display 1", [
          ...Array.from({ length: 72 }, (_, index) =>
            index % 9 < 4 ? 240 : 10,
          ),
        ]),
      );
    const persistCandidate = vi.fn().mockResolvedValue(undefined);
    const monitor = new ScreenMonitor({
      readSource,
      activeIdeFile: () => "src/App.tsx",
      recordEvent: () => undefined,
      persistCandidate,
    });

    await monitor.start(
      { id: "session-1", startedAt: new Date().toISOString() },
      configuration(),
    );
    await monitor.sampleNow();
    monitor.stop("session-1");

    expect(readSource.mock.calls.map((call) => call[0])).toEqual([
      "screen:primary",
      "screen:primary",
      "screen:primary",
    ]);
    expect(readSource.mock.calls.map((call) => call[2])).toEqual([
      { width: 160, height: 100 },
      { width: 160, height: 100 },
      { width: 1280, height: 800 },
    ]);
    expect(persistCandidate).toHaveBeenCalledOnce();
    expect(persistCandidate.mock.calls[0]?.[0].significance.shouldCapture).toBe(
      true,
    );
  });

  it("stops when its selected source disappears instead of switching sources", async () => {
    const readSource = vi
      .fn()
      .mockResolvedValueOnce(frame("screen:primary", "Display 1", pixels(10)))
      .mockResolvedValueOnce(undefined);
    const recordEvent = vi.fn();
    const monitor = new ScreenMonitor({
      readSource,
      activeIdeFile: () => undefined,
      recordEvent,
      persistCandidate: async () => undefined,
    });

    await monitor.start(
      { id: "session-1", startedAt: new Date().toISOString() },
      configuration(),
    );
    await monitor.sampleNow();

    expect(monitor.status().state).toBe("source-unavailable");
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "source_unavailable" }),
    );
    expect(readSource).toHaveBeenCalledTimes(2);
  });
});
