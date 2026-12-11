import type { HardwareProfile } from "./hardware-profiler";
import type { ModelDescriptor } from "@omi/ai-providers";

export type IntelligenceTier = "lite" | "standard" | "advanced";
export interface ModelCandidate {
  readonly id: string;
  readonly family: string;
  readonly tier: IntelligenceTier;
  readonly approximateWeightBytes: number;
  readonly minimumSystemMemoryBytes: number;
  readonly contextTokens: number;
  readonly description: string;
}
const GB = 1024 ** 3;

/** Registry entries are candidates; model quality and real peak memory remain device-dependent. */
export const MODEL_REGISTRY: readonly ModelCandidate[] = [
  {
    id: "qwen3.5:0.8b",
    family: "qwen3.5",
    tier: "lite",
    approximateWeightBytes: 1.3 * GB,
    minimumSystemMemoryBytes: 6 * GB,
    contextTokens: 4096,
    description: "Small local baseline for constrained computers.",
  },
  {
    id: "qwen3.5:2b",
    family: "qwen3.5",
    tier: "standard",
    approximateWeightBytes: 3.1 * GB,
    minimumSystemMemoryBytes: 8 * GB,
    contextTokens: 4096,
    description:
      "CPU-first prototype candidate; benchmark before recommendation.",
  },
  {
    id: "qwen3.5:4b",
    family: "qwen3.5",
    tier: "standard",
    approximateWeightBytes: 4 * GB,
    minimumSystemMemoryBytes: 12 * GB,
    contextTokens: 4096,
    description:
      "Quality comparison candidate; benchmark before recommendation.",
  },
  {
    id: "qwen3.5:9b",
    family: "qwen3.5",
    tier: "advanced",
    approximateWeightBytes: 7.6 * GB,
    minimumSystemMemoryBytes: 20 * GB,
    contextTokens: 4096,
    description: "Optional higher-resource comparison candidate.",
  },
];

export interface ModelSelection {
  readonly selected?: ModelCandidate;
  readonly available: boolean;
  readonly reason: string;
  readonly alternatives: readonly ModelCandidate[];
}

export type IntelligenceTask =
  | "requirement-extraction"
  | "context-resolution"
  | "implementation-plan"
  | "code-generation"
  | "test-repair";

export function selectModelForTask(
  profile: HardwareProfile,
  installed: readonly ModelDescriptor[],
  task: IntelligenceTask,
  preferredModelId?: string,
): ModelSelection {
  const taskTarget: Readonly<Record<IntelligenceTask, readonly string[]>> = {
    "requirement-extraction": ["qwen3.5:2b", "qwen3.5:4b", "qwen3.5:0.8b"],
    "context-resolution": ["qwen3.5:2b", "qwen3.5:4b", "qwen3.5:0.8b"],
    "implementation-plan": ["qwen3.5:4b", "qwen3.5:2b", "qwen3.5:0.8b"],
    "code-generation": ["qwen3.5:4b", "qwen3.5:2b", "qwen3.5:0.8b"],
    "test-repair": ["qwen3.5:4b", "qwen3.5:2b", "qwen3.5:0.8b"],
  };
  if (preferredModelId)
    return selectModel(profile, installed, preferredModelId);
  const base = selectModel(profile, installed);
  if (!base.available) return base;
  const installedIds = new Set(installed.map((model) => model.id));
  const compatible = taskTarget[task].find((id) => installedIds.has(id));
  if (!compatible) return base;
  const candidate = MODEL_REGISTRY.find((item) => item.id === compatible);
  if (
    candidate &&
    profile.totalMemoryBytes >= candidate.minimumSystemMemoryBytes &&
    requiredAvailableMemory(candidate) <= profile.availableMemoryBytes
  ) {
    return {
      ...base,
      selected: candidate,
      reason: `Selected ${candidate.id} for ${task} under the available memory budget.`,
    };
  }
  return base;
}
export function selectModel(
  profile: HardwareProfile,
  installed: readonly ModelDescriptor[],
  preferredModelId?: string,
): ModelSelection {
  const installedIds = new Set(installed.map((model) => model.id));
  const compatible = MODEL_REGISTRY.filter(
    (candidate) =>
      installedIds.has(candidate.id) &&
      profile.totalMemoryBytes >= candidate.minimumSystemMemoryBytes &&
      requiredAvailableMemory(candidate) <= profile.availableMemoryBytes,
  );
  const preferredCandidate = preferredModelId
    ? MODEL_REGISTRY.find((candidate) => candidate.id === preferredModelId)
    : undefined;
  const preferredIsInstalled = Boolean(
    preferredModelId && installedIds.has(preferredModelId),
  );
  const preferredMemoryBytes = preferredCandidate
    ? requiredAvailableMemory(preferredCandidate)
    : 6 * GB;
  const preferredFits =
    preferredIsInstalled &&
    profile.totalMemoryBytes >=
      (preferredCandidate?.minimumSystemMemoryBytes ?? 12 * GB) &&
    preferredMemoryBytes <= profile.availableMemoryBytes;
  const preferred = preferredFits
    ? (preferredCandidate ?? {
        id: preferredModelId!,
        family: "external",
        tier: "standard" as const,
        approximateWeightBytes: 4 * GB,
        minimumSystemMemoryBytes: 12 * GB,
        contextTokens: 4096,
        description: "User-selected model; memory estimate is conservative.",
      })
    : undefined;
  const targetModel =
    profile.totalMemoryBytes >= 20 * 1024 ** 3
      ? "qwen3.5:9b"
      : profile.totalMemoryBytes >= 12 * 1024 ** 3
        ? "qwen3.5:4b"
        : "qwen3.5:2b";
  const selected =
    preferred ??
    compatible.find((candidate) => candidate.id === targetModel) ??
    [...compatible].sort(
      (a, b) => b.approximateWeightBytes - a.approximateWeightBytes,
    )[0];
  return selected
    ? {
        selected,
        available: true,
        reason: preferred
          ? "Selected preferred model within current memory budget."
          : "Selected the largest installed candidate that fits the current memory budget.",
        alternatives: compatible.filter((item) => item.id !== selected.id),
      }
    : {
        available: false,
        reason: installed.length
          ? "Installed models exceed the current memory budget or are not in the supported candidate registry."
          : "No compatible local model is installed. Omi can still index, retrieve, and save discussions.",
        alternatives: [],
      };
}
export function requiredAvailableMemory(candidate: ModelCandidate): number {
  return Math.ceil(candidate.approximateWeightBytes * 1.35 + 768 * 1024 ** 2);
}
