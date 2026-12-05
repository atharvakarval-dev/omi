import { describe, expect, it } from "vitest";
import { LlamaCppProvider } from "./llama-cpp";
import { MockProvider } from "./mock";
import { OllamaProvider } from "./ollama";
import { assertLocalEndpoint } from "./types";
import { z } from "zod";

const OutputSchema = z.object({ answer: z.string() });

describe("local inference provider adapters", () => {
  it("rejects remote inference endpoints unless explicitly authorized over HTTPS", () => {
    expect(() => assertLocalEndpoint("https://example.com/api")).toThrow(
      /Remote inference is disabled/,
    );
    expect(() => assertLocalEndpoint("http://example.com/api", true)).toThrow(
      /HTTPS/,
    );
    expect(assertLocalEndpoint("https://example.com/api", true).hostname).toBe(
      "example.com",
    );
  });

  it("validates Ollama structured output against the caller schema", async () => {
    let requestBody: Record<string, unknown> | undefined;
    const fakeFetch: typeof fetch = async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        [
          JSON.stringify({ response: '{"answer":', done: false }),
          JSON.stringify({ response: '"grounded"}', done: false }),
          JSON.stringify({
            response: "",
            model: "qwen3.5:2b",
            prompt_eval_count: 11,
            eval_count: 4,
            eval_duration: 2_000_000_000,
            done: true,
          }),
        ].join("\n") + "\n",
        { headers: { "Content-Type": "application/x-ndjson" } },
      );
    };
    const provider = new OllamaProvider({ fetch: fakeFetch, cpuOnly: true });
    const result = await provider.generate({
      modelId: "qwen3.5:2b",
      system: "JSON",
      prompt: "x",
      schema: OutputSchema,
      maxOutputTokens: 100,
      contextTokens: 512,
      cpuThreads: 2,
    });
    expect(result.value).toEqual({ answer: "grounded" });
    expect(result.local).toBe(true);
    expect((requestBody?.options as Record<string, unknown>).num_thread).toBe(
      2,
    );
    expect((requestBody?.options as Record<string, unknown>).num_gpu).toBe(0);
    expect(result.tokensPerSecond).toBe(2);
    expect(result.firstTokenMs).toBeDefined();
    expect(requestBody?.format).toBeTruthy();
  });

  it("validates llama.cpp structured completions and reports remote locality accurately", async () => {
    const fakeFetch: typeof fetch = async () =>
      Response.json({
        choices: [
          { message: { content: JSON.stringify({ answer: "valid" }) } },
        ],
        usage: { prompt_tokens: 6, completion_tokens: 2 },
      });
    const provider = new LlamaCppProvider({
      endpoint: "https://models.example.test",
      allowRemote: true,
      fetch: fakeFetch,
    });
    const result = await provider.generate({
      modelId: "local-model",
      system: "s",
      prompt: "p",
      schema: OutputSchema,
      maxOutputTokens: 100,
      contextTokens: 512,
    });
    expect(result.value.answer).toBe("valid");
    expect(result.local).toBe(false);
  });

  it("uses the same Zod validation contract for the mock provider", async () => {
    const provider = new MockProvider(() => ({ answer: "fixture" }));
    await expect(
      provider.generate({
        modelId: "mock-v1",
        system: "",
        prompt: "",
        schema: OutputSchema,
        maxOutputTokens: 10,
        contextTokens: 100,
      }),
    ).resolves.toMatchObject({ value: { answer: "fixture" }, local: true });
  });
});
