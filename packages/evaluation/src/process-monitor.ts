import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
interface ProcessRecord {
  readonly pid: number;
  readonly rssBytes: number;
  readonly cpuMs: number;
}
export interface InferenceResourceMetrics {
  readonly peakProcessMemoryBytes: number | null;
  readonly serverCpuPercent: number | null;
  readonly sampledProcessCount: number;
}

/** Samples local inference server processes (Ollama/llama.cpp), not the Node client. */
export async function measureInferenceResources<T>(
  action: () => Promise<T>,
  sampleEveryMs = 750,
): Promise<{ value: T; resources: InferenceResourceMetrics }> {
  const start = Date.now();
  const samples: ProcessRecord[][] = [];
  samples.push(await sampleProcesses());
  let finished = false;
  let failure: unknown;
  let value: T | undefined;
  const work = action()
    .then(
      (result) => {
        value = result;
      },
      (error: unknown) => {
        failure = error;
      },
    )
    .finally(() => {
      finished = true;
    });
  while (!finished) {
    await new Promise((resolve) => setTimeout(resolve, sampleEveryMs));
    if (!finished) samples.push(await sampleProcesses());
  }
  await work;
  samples.push(await sampleProcesses());
  if (failure !== undefined) throw failure;
  const byPid = new Map<number, ProcessRecord[]>();
  for (const sample of samples)
    for (const record of sample)
      byPid.set(record.pid, [...(byPid.get(record.pid) ?? []), record]);
  const peakProcessMemoryBytes =
    samples.reduce(
      (peak, sample) =>
        Math.max(
          peak,
          sample.reduce((sum, item) => sum + item.rssBytes, 0),
        ),
      0,
    ) || null;
  const end = Date.now();
  const elapsedMs = Math.max(1, end - start);
  let cpuDeltaMs = 0;
  let sampledProcessCount = 0;
  for (const records of byPid.values()) {
    if (records.length < 2) continue;
    sampledProcessCount++;
    cpuDeltaMs += Math.max(0, records.at(-1)!.cpuMs - records[0]!.cpuMs);
  }
  return {
    value: value as T,
    resources: {
      peakProcessMemoryBytes,
      serverCpuPercent: sampledProcessCount
        ? (cpuDeltaMs / elapsedMs) * 100
        : null,
      sampledProcessCount,
    },
  };
}

async function sampleProcesses(): Promise<ProcessRecord[]> {
  try {
    if (process.platform === "win32") {
      const script =
        "Get-Process | Where-Object { $_.ProcessName -match '^(ollama|llama)' } | ForEach-Object { '{0},{1},{2}' -f $_.Id,$_.WorkingSet64,$_.TotalProcessorTime.TotalMilliseconds }";
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { timeout: 5000, windowsHide: true, maxBuffer: 64 * 1024 },
      );
      return stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [pid, rss, cpu] = line.split(",").map(Number);
          return { pid, rssBytes: rss, cpuMs: cpu };
        })
        .filter((row) => Number.isFinite(row.pid + row.rssBytes + row.cpuMs));
    }
    const { stdout } = await execFileAsync(
      "ps",
      ["-eo", "pid=,comm=,rss=,time="],
      { timeout: 5000, maxBuffer: 64 * 1024 },
    );
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .filter((row) => /^(ollama|llama)/i.test(row[1] ?? ""))
      .map((row) => ({
        pid: Number(row[0]),
        rssBytes: Number(row[2]) * 1024,
        cpuMs: parseProcessTime(row[3] ?? "0"),
      }));
  } catch {
    return [];
  }
}

function parseProcessTime(value: string): number {
  const parts = value.split(":").map(Number);
  return parts.reduce((total, part) => total * 60 + part, 0) * 1000;
}
