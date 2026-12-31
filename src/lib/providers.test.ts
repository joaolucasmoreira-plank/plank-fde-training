import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  anthropic,
  anthropicModels,
  contextTokens,
  maxRounds,
  qwen,
  qwenModels,
} from "./providers";
import { query } from "./db";
import { asOwner } from "./test-database";
import { requestCost } from "./models";
import { toolSchema, type ToolCall } from "./tool";
import { calculator } from "./tools";
import { withTrace } from "./tracing";

// A block of a streamed reply: text in pieces, or a tool call whose input
// arrives as JSON in pieces, as the Messages API streams it.
type Block = { text: string[] } | { id: string; name: string; json: string[] };

type ReplyOptions = {
  stopReason?: Anthropic.StopReason;
  usage?: { input: number; output: number; read?: number; write?: number };
};

// The events of one streamed reply, as the Messages API sends them. The usage
// in message_start is a placeholder: the real totals arrive in message_delta.
function replyEvents(pieces: string[]): Anthropic.RawMessageStreamEvent[] {
  return messageEvents([{ text: pieces }]);
}

function messageEvents(
  blocks: Block[],
  {
    stopReason = "end_turn",
    usage = { input: 25, output: 12 },
  }: ReplyOptions = {},
): Anthropic.RawMessageStreamEvent[] {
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
    ...blocks.flatMap((block, index): Anthropic.RawMessageStreamEvent[] => [
      "text" in block
        ? {
            type: "content_block_start",
            index,
            content_block: { type: "text", text: "", citations: null },
          }
        : {
            type: "content_block_start",
            index,
            content_block: {
              type: "tool_use",
              id: block.id,
              name: block.name,
              input: {},
              caller: { type: "direct" },
            },
          },
      ...("text" in block
        ? block.text.map((text): Anthropic.RawMessageStreamEvent => ({
            type: "content_block_delta",
            index,
            delta: { type: "text_delta", text },
          }))
        : block.json.map((partial_json): Anthropic.RawMessageStreamEvent => ({
            type: "content_block_delta",
            index,
            delta: { type: "input_json_delta", partial_json },
          }))),
      { type: "content_block_stop", index },
    ]),
    {
      type: "message_delta",
      delta: {
        stop_reason: stopReason,
        stop_sequence: null,
        stop_details: null,
        container: null,
      },
      usage: {
        input_tokens: usage.input,
        output_tokens: usage.output,
        cache_creation_input_tokens: usage.write ?? null,
        cache_read_input_tokens: usage.read ?? null,
        output_tokens_details: null,
        server_tool_use: null,
      },
    },
    { type: "message_stop" },
  ];
}

// A fetch that answers each request with the next reply's events as a
// server-sent event stream, the last reply to every request after it, and
// records each request's body.
function fakeFetch(...replies: Anthropic.RawMessageStreamEvent[][]) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = vi.fn(
    async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      const events = replies.length > 1 ? replies.shift()! : replies[0];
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

describe("requestCost", () => {
  const [haiku, sonnet] = anthropicModels;
  const million = { inputTokens: 1_000_000, outputTokens: 0 };

  it("prices cache reads at a tenth of the input price on Haiku and a twentieth on Sonnet", () => {
    const read = { ...million, cacheReadTokens: 1_000_000 };
    // The whole prompt is over Haiku's 100K, so its long-prompt price applies.
    expect(requestCost(haiku, read)).toBeCloseTo(0.5 / 10, 10);
    expect(requestCost(sonnet, read)).toBeCloseTo(2 / 20, 10);
  });

  it("prices cache writes at 1.25 times the input price, and the rest in full", () => {
    expect(
      requestCost(sonnet, { ...million, cacheWriteTokens: 1_000_000 }),
    ).toBeCloseTo(2.5, 10);
    expect(
      requestCost(sonnet, {
        inputTokens: 1_000_000,
        cacheReadTokens: 400_000,
        cacheWriteTokens: 100_000,
        outputTokens: 1_000,
      }),
    ).toBeCloseTo(0.5 * 2 + 0.4 * 0.1 + 0.1 * 2.5 + 0.01, 10);
  });
});

describe("traces", () => {
  const terminal = { person: "terminal", name: "chat", prompt: "p@1" };
  const hi = { messages: [{ role: "user" as const, content: "Hi" }] };
  const rows = () => query("select * from traces order by seq");

  beforeEach(async () => {
    await asOwner("truncate traces");
  });

  it("saves an Anthropic reply once, with the cached tokens in its input", async () => {
    const events = replyEvents(["Hi"]);
    const [start] = events;
    if (start.type !== "message_start") throw new Error("not message_start");
    start.message.usage.cache_read_input_tokens = 100;
    const { fetch } = fakeFetch(events);

    await withTrace(terminal, () =>
      anthropic({ apiKey: "sk-ant-test", fetch }).stream(hi, { text() {} }),
    );

    expect(await rows()).toMatchObject([
      {
        ...terminal,
        model: "claude-haiku-5-5",
        input: 125,
        cached: 100,
        output: 12,
        ok: true,
      },
    ]);
  });

  it("saves a failed reply from either provider as failed", async () => {
    const down = vi.fn(async () => new Response("no", { status: 400 }));

    for (const provider of [
      anthropic({ apiKey: "sk-ant-test", fetch: down }),
      qwen({ fetch: down }),
    ]) {
      await expect(
        withTrace(terminal, () => provider.stream(hi, { text() {} })),
      ).rejects.toThrow();
    }

    expect(await rows()).toMatchObject([
      { ...terminal, model: "claude-haiku-5-5", ok: false, dollars: null },
      { ...terminal, model: "qwen3.5:9b", ok: false, dollars: null },
    ]);
  });

  it("keeps no reply text when Qwen's line isn't JSON", async () => {
    const { fetch } = ollamaFetch(['{"message":{"content":"my secret\n']);

    await expect(
      withTrace(terminal, () => qwen({ fetch }).stream(hi, { text() {} })),
    ).rejects.toThrow("Ollama sent a line that isn't JSON");

    const [row] = await rows();
    expect(row).toMatchObject({ ok: false });
    expect(JSON.stringify(row)).not.toContain("secret");
  });

  it("saves a Qwen reply, which costs nothing", async () => {
    const { fetch } = ollamaFetch([ollamaLines(["Hi"])]);

    await withTrace(terminal, () => qwen({ fetch }).stream(hi, { text() {} }));

    expect(await rows()).toMatchObject([
      { ...terminal, model: "qwen3.5:9b", dollars: 0, cached: 0, ok: true },
    ]);
  });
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
      { text: (text) => pieces.push(text) },
    );

    expect(pieces).toEqual(["Hel", "lo, ", "world", "!"]);
  });

  it("resolves with the usage from the final event", async () => {
    const { fetch } = fakeFetch(replyEvents(["Hi"]));

    const reply = await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      { text() {} },
    );

    expect(reply).toEqual({
      usage: [
        {
          inputTokens: 25,
          outputTokens: 12,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      ],
      stop: "done",
    });
  });

  it("reports the usage so far when a reply fails partway, then passes the error on", async () => {
    // The reply starts, sends some text, then the API sends an error event
    // in place of the rest.
    const [start, ...rest] = replyEvents(["Hel", "lo"]);
    if (start.type !== "message_start") throw new Error("not message_start");
    start.message.usage.input_tokens = 25;
    const partial = [start, ...rest.slice(0, 3)];
    const fetch = vi.fn(async () => {
      const sse = [
        ...partial.map(
          (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        ),
        `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })}\n\n`,
      ].join("");
      return new Response(sse, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const pieces: string[] = [];
    const usage = vi.fn();

    await expect(
      anthropic({ apiKey: "sk-ant-test", fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        { text: (text) => pieces.push(text), usage },
      ),
    ).rejects.toThrow("Overloaded");

    expect(pieces).toEqual(["Hel", "lo"]);
    expect(usage).toHaveBeenCalledExactlyOnceWith({
      inputTokens: 25,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  });

  it("reports no usage when a reply fails before it starts", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const usage = vi.fn();

    await expect(
      anthropic({ apiKey: "sk-ant-test", fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        { text() {}, usage },
      ),
    ).rejects.toThrow("Overloaded");
    expect(usage).not.toHaveBeenCalled();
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
      { text() {} },
    );

    expect(fetch).toHaveBeenCalledOnce();
    expect(bodies[0]).toEqual({
      model: "claude-sonnet-5-5",
      messages,
      system: [
        {
          type: "text",
          text: "Be brief.",
          cache_control: { type: "ephemeral" },
        },
      ],
      max_tokens: 500,
      stream: true,
    });
  });

  it("counts the whole prompt in the input, with the cache's tokens apart", async () => {
    const { fetch } = fakeFetch(
      messageEvents([{ text: ["Hi"] }], {
        usage: { input: 100, output: 12, read: 400, write: 50 },
      }),
    );

    const reply = await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }], system: "Be brief." },
      { text() {} },
    );

    expect(reply.usage).toEqual([
      {
        inputTokens: 550,
        outputTokens: 12,
        cacheReadTokens: 400,
        cacheWriteTokens: 50,
      },
    ]);
  });

  it("counts the cache's tokens of a reply that fails partway", async () => {
    const [start] = replyEvents(["Hi"]);
    if (start.type !== "message_start") throw new Error("not message_start");
    start.message.usage.input_tokens = 100;
    start.message.usage.cache_read_input_tokens = 400;
    start.message.usage.cache_creation_input_tokens = 50;
    const fetch = vi.fn(
      async () =>
        new Response(
          `event: message_start\ndata: ${JSON.stringify(start)}\n\nevent: error\ndata: ${JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const usage = vi.fn();

    await expect(
      anthropic({ apiKey: "sk-ant-test", fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        { text() {}, usage },
      ),
    ).rejects.toThrow("Overloaded");

    expect(usage).toHaveBeenCalledExactlyOnceWith({
      inputTokens: 550,
      outputTokens: 1,
      cacheReadTokens: 400,
      cacheWriteTokens: 50,
    });
  });

  it("uses the default model and token limit when the completion leaves them out", async () => {
    const { fetch, bodies } = fakeFetch(replyEvents(["Hi"]));

    await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      { text() {} },
    );

    expect(bodies[0]).toMatchObject({
      model: anthropicModels[0].id,
      max_tokens: 2000,
    });
    expect(bodies[0]).not.toHaveProperty("system");
    expect(bodies[0]).not.toHaveProperty("output_config");
  });

  it("sends the effort as output_config.effort", async () => {
    const { fetch, bodies } = fakeFetch(replyEvents(["Hi"]));

    await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }], effort: "low" },
      { text() {} },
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
        { text() {} },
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
      { text() {} },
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
          { text() {} },
        ),
      ).rejects.toThrow("ANTHROPIC_API_KEY is malformed");
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  describe("with tools", () => {
    const question = [
      { role: "user" as const, content: "What is 1234 * 5678?" },
    ];
    const calculatorCall = (
      id: string,
      json = ['{"expression":', ' "1234 * 5678"}'],
    ) =>
      messageEvents(
        [{ text: ["Let me work it out."] }, { id, name: "calculator", json }],
        { stopReason: "tool_use", usage: { input: 100, output: 20 } },
      );

    it("sends each tool's name, description and JSON Schema", async () => {
      const { fetch, bodies } = fakeFetch(replyEvents(["Hi"]));

      await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
        { messages: question, tools: [calculator] },
        { text() {} },
      );

      expect(bodies[0].tools).toEqual([
        {
          name: "calculator",
          description: calculator.description,
          input_schema: toolSchema(calculator),
        },
      ]);
    });

    it("runs a call, sends back its tool_result, and streams the answer after it", async () => {
      const { fetch, bodies } = fakeFetch(
        calculatorCall("toolu_1"),
        messageEvents([{ text: ["It's 7,006,652."] }], {
          usage: { input: 150, output: 10 },
        }),
      );
      const pieces: string[] = [];
      const calls: ToolCall[] = [];

      const reply = await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
        { messages: question, tools: [calculator] },
        {
          text: (text) => pieces.push(text),
          tool: (call) => calls.push(call),
        },
      );

      expect(calls).toEqual([
        {
          name: "calculator",
          input: { expression: "1234 * 5678" },
          result: "7006652",
          failed: false,
        },
      ]);
      expect(pieces).toEqual(["Let me work it out.", "It's 7,006,652."]);
      expect(bodies).toHaveLength(2);
      expect(bodies[1].messages).toEqual([
        ...question,
        {
          role: "assistant",
          content: [
            { type: "text", text: "Let me work it out.", citations: null },
            {
              type: "tool_use",
              id: "toolu_1",
              name: "calculator",
              input: { expression: "1234 * 5678" },
              caller: { type: "direct" },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_1",
              content: "7006652",
            },
          ],
        },
      ]);
      expect(reply).toEqual({
        usage: [
          {
            inputTokens: 100,
            outputTokens: 20,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
          {
            inputTokens: 150,
            outputTokens: 10,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        ],
        stop: "done",
      });
    });

    it("sends a failed call back as an error result, not an exception", async () => {
      const { fetch, bodies } = fakeFetch(
        calculatorCall("toolu_1", ['{"expression": "1/0"}']),
        replyEvents(["You can't divide by zero."]),
      );
      const calls: ToolCall[] = [];

      await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
        { messages: question, tools: [calculator] },
        { text() {}, tool: (call) => calls.push(call) },
      );

      expect(calls).toMatchObject([
        { failed: true, result: "Division by zero." },
      ]);
      expect((bodies[1].messages as unknown[]).at(-1)).toEqual({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: "Division by zero.",
            is_error: true,
          },
        ],
      });
    });

    it("runs nothing when the reply is cut off at the token limit inside a call", async () => {
      const run = vi.spyOn(calculator, "run");
      const { fetch } = fakeFetch(
        messageEvents(
          [{ id: "toolu_1", name: "calculator", json: ['{"expression": "12'] }],
          { stopReason: "max_tokens" },
        ),
      );
      const tool = vi.fn();

      const reply = await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
        { messages: question, tools: [calculator] },
        { text() {}, tool },
      );

      expect(reply.stop).toBe("cut_off");
      expect(fetch).toHaveBeenCalledOnce();
      expect(tool).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      run.mockRestore();
    });

    it("says a plain reply was cut off at the token limit", async () => {
      const { fetch } = fakeFetch(
        messageEvents([{ text: ["Once upon"] }], { stopReason: "max_tokens" }),
      );

      const reply = await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
        { messages: question },
        { text() {} },
      );

      expect(reply.stop).toBe("cut_off");
    });

    it(`stops after ${maxRounds} requests, without running the last round's calls`, async () => {
      const { fetch } = fakeFetch(calculatorCall("toolu_1"));
      const tool = vi.fn();
      const usage = vi.fn();

      const reply = await anthropic({ apiKey: "sk-ant-test", fetch }).stream(
        { messages: question, tools: [calculator] },
        { text() {}, tool, usage },
      );

      expect(fetch).toHaveBeenCalledTimes(maxRounds);
      // Each request's usage is reported as it ends.
      expect(usage).toHaveBeenCalledTimes(maxRounds);
      expect(tool).toHaveBeenCalledTimes(maxRounds - 1);
      expect(reply).toEqual({
        usage: Array(maxRounds).fill({
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        }),
        stop: "rounds",
      });
    });
  });
});

// A fetch that answers with Ollama's streamed reply: the chunks as given, so a
// test can split a line across two, and records each request. Given more
// replies, it answers each request with the next, and the last after that.
function ollamaFetch(chunks: string[], init: ResponseInit = {}) {
  return ollamaReplies([chunks], init);
}

function ollamaReplies(replies: string[][], init: ResponseInit = {}) {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const fetch = vi.fn(
    async (input: string | URL | Request, request?: RequestInit) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(request?.body)),
      });
      const chunks = replies.length > 1 ? replies.shift()! : replies[0];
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

// Ollama's lines for a reply in pieces, then any tool calls on a line of
// their own, as Ollama sends them, ending with why it stopped and the token
// counts.
function ollamaLines(
  pieces: string[],
  {
    toolCalls = [],
    doneReason = "stop",
    usage = { input: 42, output: 7 },
  }: {
    toolCalls?: { name: string; arguments: unknown }[];
    doneReason?: string;
    usage?: { input: number; output: number };
  } = {},
): string {
  return [
    ...pieces.map((content) =>
      JSON.stringify({ message: { role: "assistant", content }, done: false }),
    ),
    ...(toolCalls.length === 0
      ? []
      : [
          JSON.stringify({
            message: {
              role: "assistant",
              content: "",
              tool_calls: toolCalls.map((fn) => ({ function: fn })),
            },
            done: false,
          }),
        ]),
    JSON.stringify({
      message: { role: "assistant", content: "" },
      done: true,
      done_reason: doneReason,
      prompt_eval_count: usage.input,
      eval_count: usage.output,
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
      { text() {} },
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
      { text() {} },
    );

    expect(requests[0].url).toBe("http://ollama.test/api/chat");
    expect(requests[0].body).toMatchObject({
      model: qwenModels[0].id,
      messages: [{ role: "user", content: "Hi" }],
      options: { num_predict: 2000 },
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

    const reply = await qwen({ fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      { text: (text) => pieces.push(text) },
    );

    expect(pieces).toEqual(["Hel", "lo, ", "world", "!"]);
    expect(reply).toEqual({
      usage: [{ inputTokens: 42, outputTokens: 7 }],
      stop: "done",
    });
  });

  it("reads the last line even without a newline after it", async () => {
    const { fetch } = ollamaFetch([ollamaLines(["Hi"]).trimEnd()]);

    const { usage } = await qwen({ fetch }).stream(
      { messages: [{ role: "user", content: "Hi" }] },
      { text() {} },
    );

    expect(usage).toEqual([{ inputTokens: 42, outputTokens: 7 }]);
  });

  it("says to start Ollama when nothing answers", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });

    await expect(
      qwen({ fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        { text() {} },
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
        { text() {} },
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
        { text() {} },
      ),
    ).rejects.toThrow("Ollama answered 500: out of memory");

    const during = ollamaFetch([
      `${JSON.stringify({ message: { content: "Hi" }, done: false })}\n`,
      `${JSON.stringify({ error: "model crashed" })}\n`,
    ]);
    await expect(
      qwen({ fetch: during.fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        { text() {} },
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
        { text() {} },
      ),
    ).rejects.toThrow("Ollama sent a line that isn't JSON");
  });

  it("fails when the reply ends before Ollama says it's done", async () => {
    const { fetch } = ollamaFetch([
      `${JSON.stringify({ message: { content: "Hi" }, done: false })}\n`,
    ]);

    await expect(
      qwen({ fetch }).stream(
        { messages: [{ role: "user", content: "Hi" }] },
        { text() {} },
      ),
    ).rejects.toThrow("Ollama's reply ended before it was done.");
  });

  describe("with tools", () => {
    const question = [
      { role: "user" as const, content: "What is 1234 * 5678?" },
    ];
    const calculatorCall = (expression: unknown = "1234 * 5678") =>
      ollamaLines(["Let me work it out."], {
        toolCalls: [{ name: "calculator", arguments: { expression } }],
        usage: { input: 100, output: 20 },
      });

    it("sends each tool as a function with its JSON Schema", async () => {
      const { fetch, requests } = ollamaFetch([ollamaLines(["Hi"])]);

      await qwen({ fetch }).stream(
        { messages: question, tools: [calculator] },
        { text() {} },
      );

      expect(requests[0].body.tools).toEqual([
        {
          type: "function",
          function: {
            name: "calculator",
            description: calculator.description,
            parameters: toolSchema(calculator),
          },
        },
      ]);
    });

    it("runs a call, sends back a tool message with its result, and streams the answer after it", async () => {
      const { fetch, requests } = ollamaReplies([
        [calculatorCall()],
        [
          ollamaLines(["It's 7,006,652."], {
            usage: { input: 150, output: 10 },
          }),
        ],
      ]);
      const pieces: string[] = [];
      const calls: ToolCall[] = [];

      const reply = await qwen({ fetch }).stream(
        { system: "Be brief.", messages: question, tools: [calculator] },
        {
          text: (text) => pieces.push(text),
          tool: (call) => calls.push(call),
        },
      );

      expect(calls).toEqual([
        {
          name: "calculator",
          input: { expression: "1234 * 5678" },
          result: "7006652",
          failed: false,
        },
      ]);
      expect(pieces).toEqual(["Let me work it out.", "It's 7,006,652."]);
      expect(requests).toHaveLength(2);
      expect(requests[1].body.messages).toEqual([
        { role: "system", content: "Be brief." },
        ...question,
        {
          role: "assistant",
          content: "Let me work it out.",
          tool_calls: [
            {
              function: {
                name: "calculator",
                arguments: { expression: "1234 * 5678" },
              },
            },
          ],
        },
        { role: "tool", tool_name: "calculator", content: "7006652" },
      ]);
      expect(reply).toEqual({
        usage: [
          { inputTokens: 100, outputTokens: 20 },
          { inputTokens: 150, outputTokens: 10 },
        ],
        stop: "done",
      });
    });

    it("sends a failed call back as an error in the tool message, not an exception", async () => {
      const { fetch, requests } = ollamaReplies([
        [calculatorCall(1234)],
        [ollamaLines(["Sorry."])],
      ]);
      const calls: ToolCall[] = [];

      await qwen({ fetch }).stream(
        { messages: question, tools: [calculator] },
        { text() {}, tool: (call) => calls.push(call) },
      );

      expect(calls).toMatchObject([
        { failed: true, input: { expression: 1234 } },
      ]);
      expect((requests[1].body.messages as unknown[]).at(-1)).toEqual({
        role: "tool",
        tool_name: "calculator",
        content: `Error: ${calls[0].result}`,
      });
    });

    it("runs nothing when the reply is cut off at the token limit", async () => {
      const run = vi.spyOn(calculator, "run");
      const { fetch } = ollamaFetch([
        ollamaLines([], {
          toolCalls: [{ name: "calculator", arguments: { expression: "12" } }],
          doneReason: "length",
        }),
      ]);
      const tool = vi.fn();

      const reply = await qwen({ fetch }).stream(
        { messages: question, tools: [calculator] },
        { text() {}, tool },
      );

      expect(reply.stop).toBe("cut_off");
      expect(fetch).toHaveBeenCalledOnce();
      expect(tool).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      run.mockRestore();
    });

    it("runs the calls of a reply whose last line has no done_reason", async () => {
      const lines = calculatorCall().replace(',"done_reason":"stop"', "");
      expect(lines).not.toContain("done_reason");
      const { fetch } = ollamaReplies([[lines], [ollamaLines(["Done."])]]);
      const tool = vi.fn();

      await qwen({ fetch }).stream(
        { messages: question, tools: [calculator] },
        { text() {}, tool },
      );

      expect(tool).toHaveBeenCalledOnce();
    });

    it(`stops after ${maxRounds} requests, without running the last round's calls`, async () => {
      const { fetch } = ollamaFetch([calculatorCall()]);
      const tool = vi.fn();
      const usage = vi.fn();

      const reply = await qwen({ fetch }).stream(
        { messages: question, tools: [calculator] },
        { text() {}, tool, usage },
      );

      expect(fetch).toHaveBeenCalledTimes(maxRounds);
      // Each request's usage is reported as it ends.
      expect(usage).toHaveBeenCalledTimes(maxRounds);
      expect(tool).toHaveBeenCalledTimes(maxRounds - 1);
      expect(reply).toEqual({
        usage: Array(maxRounds).fill({ inputTokens: 100, outputTokens: 20 }),
        stop: "rounds",
      });
    });
  });
});
