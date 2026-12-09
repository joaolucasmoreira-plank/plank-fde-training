import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  anthropic,
  anthropicModels,
  defaultMaxTokens,
  contextTokens,
  qwen,
  qwenModels,
} from "./providers";

// The events of one streamed reply, as the Messages API sends them. The usage
// in message_start is a placeholder: the real totals arrive in message_delta.
function replyEvents(pieces: string[]): Anthropic.RawMessageStreamEvent[] {
  return [
    {
      type: "message_start",
      message: {
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [],
        container: null,
        diagnostics: null,
        stop_details: null,
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_creation: null,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: null,
          inference_geo: null,
          output_tokens_details: null,
          server_tool_use: null,
          service_tier: null,
          speed: null,
        },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "", citations: null },
    },
    ...pieces.map((text): Anthropic.RawMessageStreamEvent => ({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    })),
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: {
        stop_reason: "end_turn",
        stop_sequence: null,
        stop_details: null,
        container: null,
      },
      usage: {
        input_tokens: 25,
        output_tokens: 12,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
        output_tokens_details: null,
        server_tool_use: null,
      },
    },
    { type: "message_stop" },
  ];
}

// A fetch that answers every request with the events as a server-sent event
// stream, and records each request's body.
function fakeFetch(events: Anthropic.RawMessageStreamEvent[]) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = vi.fn(
    async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      const sse = events
        .map(
          (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        )
        .join("");
      return new Response(sse, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  );
  return { fetch, bodies };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("anthropic", () => {
  it("lists Haiku first, so it is the default model", () => {
    const provider = anthropic({ apiKey: "sk-ant-test" });

    expect(provider.name).toBe("Anthropic");
    expect(provider.models.map((model) => model.id)).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
    ]);
  });

  it("prices Haiku prompts over 100K tokens higher", () => {
    expect(anthropicModels[0].longPrompt).toEqual({
      over: 100_000,
      price: { input: 0.5, output: 2.5 },
    });
  });

  it("passes the text deltas to onText in order", async () => {
    const { fetch } = fakeFetch(replyEvents(["Hel", "lo, ", "world", "!"]));
    const pieces: string[] = [];

    await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      (text) => pieces.push(text),
    );

    expect(pieces).toEqual(["Hel", "lo, ", "world", "!"]);
  });

  it("resolves with the usage from the final event", async () => {
    const { fetch } = fakeFetch(replyEvents(["Hi"]));

    const usage = await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      () => {},
    );

    expect(usage).toEqual({ inputTokens: 25, outputTokens: 12 });
  });

  it("sends the model, the messages, the token limit and the system prompt", async () => {
    const { fetch, bodies } = fakeFetch(replyEvents(["Hi"]));
    const messages = [
      { role: "user" as const, content: "Hi" },
      { role: "assistant" as const, content: "Hello" },
      { role: "user" as const, content: "How are you?" },
    ];

    await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
      {
        model: "claude-sonnet-5-5",
        messages,
        system: "Be brief.",
        maxTokens: 500,
      },
      () => {},
    );

    expect(fetch).toHaveBeenCalledOnce();
    expect(bodies[0]).toEqual({
      model: "claude-sonnet-5-5",
      messages,
      system: "Be brief.",
      max_tokens: 500,
      stream: true,
    });
  });

  it("uses the default model and token limit when the completion leaves them out", async () => {
    const { fetch, bodies } = fakeFetch(replyEvents(["Hi"]));

    await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      () => {},
    );

    expect(bodies[0]).toMatchObject({
      model: anthropicModels[0].id,
      max_tokens: defaultMaxTokens,
    });
    expect(bodies[0]).not.toHaveProperty("system");
    expect(bodies[0]).not.toHaveProperty("output_config");
  });

  it("sends the effort as output_config.effort", async () => {
    const { fetch, bodies } = fakeFetch(replyEvents(["Hi"]));

    await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }], effort: "low" },
      () => {},
    );

    expect(bodies[0]).toMatchObject({ output_config: { effort: "low" } });
  });

  it("without an API key, fails only on stream, naming the key, and sends nothing", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.resetModules();
    const { anthropic: anthropicWithoutKey } = await import("./providers");
    const { fetch } = fakeFetch(replyEvents(["Hi"]));

    const provider = anthropicWithoutKey({ fetch });

    await expect(
      provider.stream(
        { messages: [{ role: "user", content: "Hi" }] },
        () => {},
      ),
    ).rejects.toThrow("ANTHROPIC_API_KEY is not set");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("with a malformed key from the environment, fails only on stream, without echoing it", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "notakeysecret");
    vi.resetModules();
    const { anthropic: anthropicWithBadKey } = await import("./providers");
    const { fetch } = fakeFetch(replyEvents(["Hi"]));

    const result = anthropicWithBadKey({ fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      () => {},
    );

    await expect(result).rejects.toThrow(
      "ANTHROPIC_API_KEY is malformed. Expected an Anthropic API key, starting with sk-ant-",
    );
    await expect(result).rejects.not.toThrow("notakeysecret");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([" sk-ant-test", '"sk-ant-test"'])(
    "rejects the passed key %j on stream, and sends nothing",
    async (apiKey) => {
      const { fetch } = fakeFetch(replyEvents(["Hi"]));

      await expect(
        anthropic({ apiKey, fetch }).stream(
          { messages: [{ role: "user", content: "Hi" }] },
          () => {},
        ),
      ).rejects.toThrow("ANTHROPIC_API_KEY is malformed");
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});

// A fetch that answers with Ollama's streamed reply: the chunks as given, so a
// test can split a line across two, and records each request.
function ollamaFetch(chunks: string[], init: ResponseInit = {}) {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const fetch = vi.fn(
    async (input: string | URL | Request, request?: RequestInit) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(request?.body)),
      });
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
          controller.close();
        },
      });
      return new Response(body, init);
    },
  );
  return { fetch, requests };
}

// Ollama's lines for a reply in pieces, ending with the token counts.
function ollamaLines(pieces: string[]): string {
  return [
    ...pieces.map((content) =>
      JSON.stringify({ message: { role: "assistant", content }, done: false }),
    ),
    JSON.stringify({
      message: { role: "assistant", content: "" },
      done: true,
      done_reason: "stop",
      prompt_eval_count: 42,
      eval_count: 7,
    }),
  ]
    .map((line) => `${line}\n`)
    .join("");
}

describe("qwen", () => {
  it("serves qwen3.5:9b for free and takes a temperature, not an effort", () => {
    const provider = qwen();

    expect(provider.name).toBe("Qwen");
    expect(provider.models).toEqual([
      { id: "qwen3.5:9b", price: { input: 0, output: 0 } },
    ]);
    expect(provider.options).toEqual(["temperature"]);
  });

  it("sends the model, the system prompt first, the conversation, the token limit and the temperature", async () => {
    const { fetch, requests } = ollamaFetch([ollamaLines(["Hi"])]);
    const messages = [
      { role: "user" as const, content: "Hi" },
      { role: "assistant" as const, content: "Hello" },
      { role: "user" as const, content: "How are you?" },
    ];

    await qwen({ fetch }).stream(
      {
        model: "qwen3.5:9b",
        messages,
        system: "Be brief.",
        maxTokens: 500,
        temperature: 0.2,
      },
      () => {},
    );

    expect(requests).toEqual([
      {
        url: "http://localhost:11434/api/chat",
        body: {
          model: "qwen3.5:9b",
          messages: [{ role: "system", content: "Be brief." }, ...messages],
          stream: true,
          think: false,
          keep_alive: "30m",
          options: {
            num_ctx: contextTokens,
            num_predict: 500,
            temperature: 0.2,
          },
        },
      },
    ]);
  });

  it("uses the default model and token limit, and no temperature, when the completion leaves them out", async () => {
    const { fetch, requests } = ollamaFetch([ollamaLines(["Hi"])]);

    await qwen({ fetch, host: "http://ollama.test" }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      () => {},
    );

    expect(requests[0].url).toBe("http://ollama.test/api/chat");
    expect(requests[0].body).toMatchObject({
      model: qwenModels[0].id,
      messages: [{ role: "user", content: "Hi" }],
      options: { num_predict: defaultMaxTokens },
    });
    expect(requests[0].body.options).not.toHaveProperty("temperature");
  });

  it("passes the text to onText in order, even when a line is split across chunks, and resolves with Ollama's token counts", async () => {
    const lines = ollamaLines(["Hel", "lo, ", "world", "!"]);
    const { fetch } = ollamaFetch([
      lines.slice(0, 30),
      lines.slice(30, 95),
      lines.slice(95),
    ]);
    const pieces: string[] = [];

    const usage = await qwen({ fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      (text) => pieces.push(text),
    );

    expect(pieces).toEqual(["Hel", "lo, ", "world", "!"]);
    expect(usage).toEqual({ inputTokens: 42, outputTokens: 7 });
  });

  it("reads the last line even without a newline after it", async () => {
    const { fetch } = ollamaFetch([ollamaLines(["Hi"]).trimEnd()]);

    const usage = await qwen({ fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      () => {},
    );

    expect(usage).toEqual({ inputTokens: 42, outputTokens: 7 });
  });

  it("says to start Ollama when nothing answers", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });

    await expect(
      qwen({ fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        () => {},
      ),
    ).rejects.toThrow(
      "Ollama isn't running at http://localhost:11434. Start it with `ollama serve`",
    );
  });

  it("says to pull the model when Ollama doesn't have it", async () => {
    const { fetch } = ollamaFetch(
      [JSON.stringify({ error: "model 'qwen3.5:9b' not found" })],
      { status: 404 },
    );

    await expect(
      qwen({ fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        () => {},
      ),
    ).rejects.toThrow(
      "Ollama doesn't have qwen3.5:9b. Download it with `ollama pull qwen3.5:9b`",
    );
  });

  it("passes on any other error Ollama sends, before or during the reply", async () => {
    const before = ollamaFetch([JSON.stringify({ error: "out of memory" })], {
      status: 500,
    });
    await expect(
      qwen({ fetch: before.fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        () => {},
      ),
    ).rejects.toThrow("Ollama answered 500: out of memory");

    const during = ollamaFetch([
      `${JSON.stringify({ message: { content: "Hi" }, done: false })}\n`,
      `${JSON.stringify({ error: "model crashed" })}\n`,
    ]);
    await expect(
      qwen({ fetch: during.fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        () => {},
      ),
    ).rejects.toThrow("Ollama failed: model crashed");
  });

  it("names Ollama when its last line isn't JSON", async () => {
    const { fetch } = ollamaFetch([
      `${JSON.stringify({ message: { content: "Hi" }, done: false })}\n{"done":tr`,
    ]);

    await expect(
      qwen({ fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        () => {},
      ),
    ).rejects.toThrow('Ollama sent a line that isn\'t JSON: {"done":tr');
  });

  it("fails when the reply ends before Ollama says it's done", async () => {
    const { fetch } = ollamaFetch([
      `${JSON.stringify({ message: { content: "Hi" }, done: false })}\n`,
    ]);

    await expect(
      qwen({ fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        () => {},
      ),
    ).rejects.toThrow("Ollama's reply ended before it was done.");
  });
});
