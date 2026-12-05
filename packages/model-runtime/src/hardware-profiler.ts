import {
  availableParallelism,
  cpus,
  freemem,
  totalmem,
  arch,
  platform,
} from "node:os";

export interface GpuProfile {
  readonly vendor: string;
  readonly name: string;
  readonly totalMemoryBytes?: number;
  readonly availableMemoryBytes?: number;
  readonly acceleration: "cuda" | "metal" | "vulkan" | "rocm" | "unknown";
}
export interface HardwareProfile {
  readonly platform: NodeJS.Platform;
  readonly architecture: string;
  readonly logicalCores: number;
  readonly cpuModel: string;
  readonly totalMemoryBytes: number;
  readonly availableMemoryBytes: number;
  readonly gpus: readonly GpuProfile[];
  readonly capturedAt: string;
}
export type GpuDetector = () => Promise<readonly GpuProfile[]>;

/** GPU probing is optional and injectable; the base profile is CPU-only and needs no vendor SDK. */
export async function profileHardware(
  detectGpu?: GpuDetector,
): Promise<HardwareProfile> {
  const processors = cpus();
  let gpus: readonly GpuProfile[] = [];
  try {
    gpus = detectGpu ? await detectGpu() : [];
  } catch {
    gpus = [];
  }
  return {
    platform: platform(),
    architecture: arch(),
    logicalCores: Math.max(1, availableParallelism()),
    cpuModel: processors[0]?.model ?? "Unknown CPU",
    totalMemoryBytes: totalmem(),
    availableMemoryBytes: freemem(),
    gpus,
    capturedAt: new Date().toISOString(),
  };
}
