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

  it("allows an idle monitor from a previous session to be stopped again", async () => {
    const monitor = new ScreenMonitor({
      readSource: vi
        .fn()
        .mockResolvedValue(frame("screen:primary", "Display 1", pixels(10))),
      activeIdeFile: () => undefined,
      recordEvent: () => undefined,
      persistCandidate: async () => undefined,
    });
    await monitor.start(
      { id: "session-1", startedAt: new Date().toISOString() },
      configuration(),
    );
    await monitor.stopAndWait("session-1");

    await expect(monitor.stopAndWait("session-2")).resolves.toMatchObject({
      state: "idle",
    });
  });

  it("still rejects stopping an active monitor from another session", async () => {
    const monitor = new ScreenMonitor({
      readSource: vi
        .fn()
        .mockResolvedValue(frame("screen:primary", "Display 1", pixels(10))),
      activeIdeFile: () => undefined,
      recordEvent: () => undefined,
      persistCandidate: async () => undefined,
    });
    await monitor.start(
      { id: "session-1", startedAt: new Date().toISOString() },
      configuration(),
    );

    expect(() => monitor.stop("session-2")).toThrow(
      "The screen monitor belongs to another session.",
    );
    await monitor.stopAndWait("session-1");
  });

  it("does not resume monitoring when its pending start is stopped", async () => {
    let resolveFrame: (value: ScreenFrame) => void = () => undefined;
    const readSource = vi.fn(
      () => new Promise<ScreenFrame>((resolve) => (resolveFrame = resolve)),
    );
    const monitor = new ScreenMonitor({
      readSource,
      activeIdeFile: () => undefined,
      recordEvent: () => undefined,
      persistCandidate: async () => undefined,
    });
    const starting = monitor.start(
      { id: "session-1", startedAt: new Date().toISOString() },
      configuration(),
    );
    await monitor.stopAndWait("session-1");
    resolveFrame(frame("screen:primary", "Display 1", pixels(10)));

    await expect(starting).resolves.toMatchObject({ state: "idle" });
    expect(monitor.status().state).toBe("idle");
  });
});
