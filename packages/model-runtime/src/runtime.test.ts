import { describe, expect, it } from "vitest";
import {
  selectModel,
  selectModelForTask,
  requiredAvailableMemory,
  MODEL_REGISTRY,
} from "./model-registry";
import { ResourceScheduler } from "./resource-scheduler";
import type { HardwareProfile } from "./hardware-profiler";

const GB = 1024 ** 3;
const profile = (total: number, available: number): HardwareProfile => ({
  platform: "win32",
  architecture: "arm64",
  logicalCores: 8,
  cpuModel: "fixture CPU",
  totalMemoryBytes: total,
  availableMemoryBytes: available,
  gpus: [],
  capturedAt: new Date().toISOString(),
});
const descriptor = (id: string) => ({
  id,
  providerId: "ollama",
  displayName: id,
  local: true,
  supportsStructuredOutput: true,
  supportsVision: false,
});

describe("hardware-aware model selection and scheduler", () => {
  it("routes coding and verification to the largest practical candidate", () => {
    const result = selectModelForTask(
      profile(16 * GB, 12 * GB),
      [
        descriptor("qwen3.5:0.8b"),
        descriptor("qwen3.5:2b"),
        descriptor("qwen3.5:4b"),
      ],
      "code-generation",
    );
    expect(result.selected?.id).toBe("qwen3.5:4b");
  });
  it("prefers the 2B prototype on an 8 GB CPU-only device when its budget fits", () => {
    const result = selectModel(profile(8 * GB, 7 * GB), [
      descriptor("qwen3.5:0.8b"),
      descriptor("qwen3.5:2b"),
    ]);
    expect(result.selected?.id).toBe("qwen3.5:2b");
  });
  it("falls back to a smaller installed model when memory is constrained", () => {
    const small = MODEL_REGISTRY.find((item) => item.id === "qwen3.5:0.8b")!;
    const result = selectModel(
      profile(8 * GB, requiredAvailableMemory(small) + 1),
      [descriptor("qwen3.5:0.8b"), descriptor("qwen3.5:2b")],
    );
    expect(result.selected?.id).toBe("qwen3.5:0.8b");
  });
  it("returns a clear no-model fallback instead of auto-downloading", () => {
    const result = selectModel(profile(8 * GB, 7 * GB), []);
    expect(result.available).toBe(false);
    expect(result.reason).toMatch(/No compatible local model/);
  });
  it("allows a user-selected model from another provider with conservative memory bounds", () => {
    const result = selectModel(
      profile(16 * GB, 12 * GB),
      [{ ...descriptor("qwen-local"), providerId: "llama-cpp" }],
      "qwen-local",
    );
    expect(result.selected?.id).toBe("qwen-local");
  });
  it("defers work above the available memory budget and runs bounded work", async () => {
    const scheduler = new ResourceScheduler({
      availableMemory: () => 2 * GB,
      reservedMemoryBytes: 1 * GB,
    });
    await expect(
      scheduler.schedule(
        "large",
        { estimatedMemoryBytes: 2 * GB },
        async () => 1,
      ),
    ).resolves.toEqual({ state: "deferred" });
    await expect(
      scheduler.schedule(
        "small",
        { estimatedMemoryBytes: 512 * 1024 ** 2 },
        async () => 7,
      ),
    ).resolves.toEqual({ state: "completed", value: 7 });
    await scheduler.dispose();
  });
});
