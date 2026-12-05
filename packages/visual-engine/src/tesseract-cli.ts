import { spawn } from "node:child_process";
import type { OCRRegion } from "@omi/contracts";

export interface OCRProvider {
  readonly id: string;
  health(signal?: AbortSignal): Promise<{ available: boolean; detail: string }>;
  recognize(
    imagePath: string,
    signal?: AbortSignal,
  ): Promise<{ text: string; regions: OCRRegion[]; language: string }>;
}

/** Uses a user-installed Tesseract executable. It never downloads runtimes or language data. */
export class TesseractCliProvider implements OCRProvider {
  readonly id = "tesseract-cli";
  readonly executable = process.env.OMI_TESSERACT_PATH?.trim() || "tesseract";
  readonly language = normalizeLanguage(process.env.OMI_OCR_LANGUAGE ?? "eng");
  readonly tessdataDirectory = process.env.OMI_TESSDATA_DIR?.trim();
  constructor(private readonly timeoutMs = 60_000) {}

  async health(signal?: AbortSignal) {
    try {
      const result = await execute(
        this.executable,
        ["--version"],
        { timeoutMs: 5000, maxOutputBytes: 4000 },
        signal,
        this.tessdataDirectory,
      );
      const version = result.stdout.trim().split(/\r?\n/, 1)[0];
      return { available: true, detail: version || "Tesseract is available." };
    } catch (error) {
      return {
        available: false,
        detail:
          error instanceof Error
            ? error.message
            : "Configure a local Tesseract executable to enable OCR.",
      };
    }
  }

  async recognize(imagePath: string, signal?: AbortSignal) {
    if (!imagePath || imagePath.length > 4096)
      throw new Error("The screenshot path is invalid.");
    const { stdout } = await execute(
      this.executable,
      [imagePath, "stdout", "--psm", "6", "-l", this.language, "tsv"],
      { timeoutMs: this.timeoutMs, maxOutputBytes: 2 * 1024 * 1024 },
      signal,
      this.tessdataDirectory,
    );
    return parseTesseractTsv(stdout, this.language);
  }
}

export function parseTesseractTsv(
  output: string,
  language = "eng",
): { text: string; regions: OCRRegion[]; language: string } {
  const lines = output.split(/\r?\n/);
  const regions: OCRRegion[] = [];
  for (const line of lines.slice(1)) {
    const columns = line.split("\t");
    if (columns.length < 12) continue;
    const text = columns.slice(11).join("\t").trim();
    if (!text) continue;
    const left = nonnegativeInteger(columns[6]);
    const top = nonnegativeInteger(columns[7]);
    const width = nonnegativeInteger(columns[8]);
    const height = nonnegativeInteger(columns[9]);
    const confidence = Number(columns[10]);
    regions.push({
      text: text.slice(0, 4000),
      left,
      top,
      width,
      height,
      ...(Number.isFinite(confidence) && confidence >= 0
        ? { confidence: Math.min(100, confidence) }
        : {}),
    });
    if (regions.length >= 20_000) break;
  }
  return {
    text: regions
      .map((region) => region.text)
      .join(" ")
      .slice(0, 100_000),
    regions,
    language,
  };
}

function normalizeLanguage(language: string): string {
  const value = language.trim();
  if (!/^[A-Za-z0-9_+-]{2,32}$/.test(value))
    throw new Error(
      "OMI_OCR_LANGUAGE must contain a valid Tesseract language code.",
    );
  return value;
}

function nonnegativeInteger(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isSafeInteger(parsed) ? Math.max(0, parsed) : 0;
}

function execute(
  executable: string,
  args: readonly string[],
  options: { timeoutMs: number; maxOutputBytes: number },
  signal?: AbortSignal,
  tessdataDirectory?: string,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const child = spawn(executable, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ...(tessdataDirectory ? { TESSDATA_PREFIX: tessdataDirectory } : {}),
      },
    });
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    let settled = false;
    const finish = (
      error?: Error,
      value?: { stdout: string; stderr: string },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(value!);
    };
    const abort = () => child.kill();
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error("Local OCR timed out."));
    }, options.timeoutMs);
    timer.unref?.();
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      outputBytes += Buffer.byteLength(chunk);
      if (outputBytes > options.maxOutputBytes) {
        child.kill();
        finish(new Error("Local OCR returned too much text."));
      } else stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.once("error", (error) =>
      finish(
        new Error(
          `Local OCR runtime could not start: ${error.message.slice(0, 500)}`,
        ),
      ),
    );
    child.once("close", (code) => {
      if (signal?.aborted) return finish(new Error("Local OCR was cancelled."));
      if (code !== 0)
        return finish(
          new Error(
            stderr.trim()
              ? `Local OCR failed: ${stderr.trim().slice(0, 800)}`
              : `Local OCR exited with status ${code}.`,
          ),
        );
      finish(undefined, { stdout, stderr });
    });
  });
}
