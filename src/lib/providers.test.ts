import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { anthropic, anthropicModels, defaultMaxTokens } from "./providers";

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
});
