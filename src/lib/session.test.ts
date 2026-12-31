import { describe, expect, it, vi } from "vitest";

import type { Completion, Option, Provider, Usage } from "./providers";
import { Session } from "./session";
import { query } from "./db";
import { asOwner } from "./test-database";
import { systemPrompt } from "./system-prompt";

import { z } from "zod";
import { tool, type Tool, type ToolCall } from "./tool";
import { calculator, readUrl, saveNoteTool } from "./tools";
import { startTrace } from "./tracing";

// read_url's real page reading, which the rule under test wraps.
vi.mock("./web", async (original) => ({
  ...(await original<typeof import("./web")>()),
  readPage: async (url: string) => `read ${url}`,
}));

// A provider that answers each turn with the next reply in the list and
// records every completion it was asked for. A reply that is an Error fails
// the turn after streaming a piece of text.
function fakeProvider(
  replies: (string | Error)[],
  usage: Usage = { inputTokens: 1000, outputTokens: 100 },
  options: Option[] = ["effort", "temperature"],
) {
  const completions: Completion[] = [];
  const provider: Provider = {
    name: "Fake",
    options,
    models: [
      { id: "small", price: { input: 1, output: 5 } },
      { id: "large", price: { input: 10, output: 50 } },
    ],
    stream: vi.fn(async (completion, { text: onText }) => {
      completions.push({
        ...completion,
        messages: structuredClone(completion.messages),
      });
      const reply = replies.shift() ?? "OK";
      if (reply instanceof Error) {
        onText("Partial");
        throw reply;
      }
      for (const word of reply.split(/(?<= )/)) onText(word);
      return { usage: [usage], stop: "done" as const };
    }),
  };
  return { provider, completions };
}

// A provider whose one model charges more for prompts over 100K tokens,
// answering with the usage given for each turn.
function longPromptProvider(usages: Usage[]): Provider {
  return {
    name: "Fake",
    options: [],
    models: [
      {
        id: "small",
        price: { input: 1, output: 5 },
        longPrompt: { over: 100_000, price: { input: 2, output: 10 } },
      },
    ],
    stream: vi.fn(async (_completion, { text: onText }) => {
      onText("OK");
      return { usage: [usages.shift()!], stop: "done" as const };
    }),
  };
}

describe("Session", () => {
  it("starts on the provider's first model with WorkBot's system prompt", () => {
    const { provider } = fakeProvider([]);

    const session = new Session({ provider });

    expect(session.model.id).toBe("small");
    expect(session.system).toBe(systemPrompt);
    expect(session.messages).toEqual([]);
  });

  it("streams the reply and keeps both messages, so the next turn sends the whole conversation", async () => {
    const { provider, completions } = fakeProvider([
      "Hello Ana.",
      "Your name is Ana.",
    ]);
    const session = new Session({ provider, effort: "low", maxTokens: 500 });
    const pieces: string[] = [];

    await session.send("My name is Ana.", {
      text: (text) => pieces.push(text),
    });
    await session.send("What's my name?", { text() {} });

    expect(pieces.join("")).toBe("Hello Ana.");
    expect(completions[1]).toEqual({
      model: "small",
      system: systemPrompt,
      maxTokens: 500,
      effort: "low",
      messages: [
        { role: "user", content: "My name is Ana." },
        { role: "assistant", content: "Hello Ana." },
        { role: "user", content: "What's my name?" },
      ],
    });
    expect(session.messages).toHaveLength(4);
    expect(session.turns).toHaveLength(2);
  });

  it("traces its turns apart from the web chat's versions: the code's prompt, or a custom one", async () => {
    await asOwner("truncate traces");
    const { provider } = fakeProvider([]);
    provider.stream = async (_completion, { text }) => {
      text("OK");
      await startTrace("small")({});
      return { usage: [], stop: "done" as const };
    };

    await new Session({ provider }).send("Hi", { text() {} });
    await new Session({ provider, system: "Rhyme." }).send("Hi", { text() {} });

    expect(await query("select prompt from traces order by seq")).toEqual([
      { prompt: "workbot/system@code" },
      { prompt: "custom" },
    ]);
  });

  it("leaves nothing in the history when a turn fails, and passes the error on", async () => {
    const { provider, completions } = fakeProvider([
      "Hello.",
      new Error("overloaded"),
      "Still here.",
    ]);
    const session = new Session({ provider });
    await session.send("Hi", { text() {} });

    await expect(session.send("Are you there?", { text() {} })).rejects.toThrow(
      "overloaded",
    );

    expect(session.messages).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello." },
    ]);
    expect(session.turns).toHaveLength(1);
    // Nothing was billed for the failed turn, so it isn't counted.
    expect(session.turnCount()).toBe(1);

    await session.send("Try again", { text() {} });
    expect(completions[2].messages.map((message) => message.content)).toEqual([
      "Hi",
      "Hello.",
      "Try again",
    ]);
  });

  it("keeps nothing when the reply has no text", async () => {
    const { provider } = fakeProvider([""]);
    const session = new Session({ provider });

    await expect(session.send("Hi", { text() {} })).rejects.toThrow(
      "The model sent no text.",
    );
    expect(session.messages).toEqual([]);
    expect(session.turns).toEqual([]);
    // Its tokens were still billed, so it counts as a turn.
    expect(session.cost().outputTokens).toBe(100);
    expect(session.turnCount()).toBe(1);
    expect(session.turnCount("Fake")).toBe(1);
    expect(session.turnCount("Other")).toBe(0);
  });

  it("returns the stop, keeping nothing, when a reply is cut off before any text", async () => {
    const provider: Provider = {
      name: "Fake",
      options: [],
      models: [{ id: "small", price: { input: 1, output: 5 } }],
      stream: vi.fn(async () => ({
        usage: [{ inputTokens: 100, outputTokens: 20 }],
        stop: "cut_off" as const,
      })),
    };
    const session = new Session({ provider });

    await expect(session.send("Hi", { text() {} })).resolves.toEqual({
      usage: [{ inputTokens: 100, outputTokens: 20 }],
      stop: "cut_off",
    });
    expect(session.messages).toEqual([]);
    expect(session.turns).toEqual([]);
    expect(session.cost().outputTokens).toBe(20);
    expect(session.turnCount()).toBe(1);
  });

  it("still counts the requests that ended before a later one failed", async () => {
    const provider: Provider = {
      name: "Fake",
      options: [],
      models: [{ id: "small", price: { input: 1, output: 5 } }],
      stream: vi.fn(async (_completion, events) => {
        events.usage?.({ inputTokens: 1000, outputTokens: 100 });
        throw new Error("overloaded");
      }),
    };
    const session = new Session({ provider, tools: [calculator] });

    await expect(session.send("Hi", { text() {} })).rejects.toThrow(
      "overloaded",
    );
    expect(session.messages).toEqual([]);
    expect(session.turns).toEqual([]);
    expect(session.cost()).toMatchObject({
      inputTokens: 1000,
      outputTokens: 100,
    });
    expect(session.turnCount()).toBe(1);
  });

  it("sends its tools with each turn, and none when it has none", async () => {
    const withTools = fakeProvider(["One."]);
    const without = fakeProvider(["Two."]);

    await new Session({
      provider: withTools.provider,
      tools: [calculator],
    }).send("Hi", { text() {} });
    await new Session({ provider: without.provider }).send("Hi", {
      text() {},
    });

    expect(withTools.completions[0].tools).toEqual([calculator]);
    expect(without.completions[0]).not.toHaveProperty("tools");
  });

  it("passes on the tool calls and how the reply stopped, and keeps only the reply's text, a paragraph per round", async () => {
    const call: ToolCall = {
      name: "calculator",
      input: { expression: "1234 * 5678" },
      result: "7006652",
      failed: false,
    };
    const provider: Provider = {
      name: "Fake",
      options: [],
      models: [{ id: "small", price: { input: 1, output: 5 } }],
      stream: vi.fn(async (_completion, events) => {
        events.text("Let me work it out.");
        events.tool?.(call);
        events.tool?.(call);
        events.text("It's 7,006,652.");
        return {
          usage: [
            { inputTokens: 100, outputTokens: 20 },
            { inputTokens: 200, outputTokens: 10 },
          ],
          stop: "rounds" as const,
        };
      }),
    };
    const session = new Session({ provider, tools: [calculator] });
    const pieces: string[] = [];
    const calls: ToolCall[] = [];

    const reply = await session.send("What is 1234 * 5678?", {
      text: (text) => pieces.push(text),
      tool: (toolCall) => calls.push(toolCall),
    });

    expect(reply.stop).toBe("rounds");
    expect(pieces).toEqual(["Let me work it out.", "It's 7,006,652."]);
    expect(calls).toEqual([call, call]);
    expect(session.messages).toEqual([
      { role: "user", content: "What is 1234 * 5678?" },
      { role: "assistant", content: "Let me work it out.\n\nIt's 7,006,652." },
    ]);
    expect(session.cost()).toMatchObject({
      inputTokens: 300,
      outputTokens: 30,
    });
  });

  it("offers only the tools its level reaches, the public ones without a level", () => {
    const { provider } = fakeProvider([]);
    const tools = [calculator, saveNoteTool];

    expect(new Session({ provider, tools }).tools).toEqual([calculator]);
    expect(new Session({ provider, tools, level: "agent" }).tools).toEqual(
      tools,
    );
  });

  it("keeps a reply that only called tools, saying which ran", async () => {
    const provider: Provider = {
      name: "Fake",
      options: [],
      models: [{ id: "small", price: { input: 1, output: 5 } }],
      stream: vi.fn(async (_completion, events) => {
        events.tool?.({
          name: "save_note",
          input: { content: "Milk" },
          result: "Saved the note.",
          failed: false,
        });
        return {
          usage: [{ inputTokens: 100, outputTokens: 10 }],
          stop: "done" as const,
        };
      }),
    };
    const session = new Session({ provider, tools: [calculator] });

    await session.send("Note: milk", { text() {} });

    expect(session.messages).toEqual([
      { role: "user", content: "Note: milk" },
      { role: "assistant", content: "(Called save_note, with no reply.)" },
    ]);
    expect(session.turns).toHaveLength(1);
  });

  it("sends the temperature, and leaves out the options a provider doesn't take", async () => {
    const both = fakeProvider(["One."]);
    const onlyTemperature = fakeProvider(["Two."], undefined, ["temperature"]);
    const session = new Session({
      provider: both.provider,
      effort: "high",
      temperature: 0.2,
    });

    await session.send("Hi", { text() {} });
    session.use(onlyTemperature.provider);
    await session.send("Hi again", { text() {} });

    expect(both.completions[0]).toMatchObject({
      effort: "high",
      temperature: 0.2,
    });
    expect(onlyTemperature.completions[0]).toMatchObject({ temperature: 0.2 });
    expect(onlyTemperature.completions[0]).not.toHaveProperty("effort");
  });

  it("counts a free provider's turns at $0 next to a paid one's", async () => {
    const paid = fakeProvider(["Paid."]);
    const free: Provider = {
      name: "Free",
      options: [],
      models: [{ id: "local", price: { input: 0, output: 0 } }],
      stream: vi.fn(async (_completion, { text: onText }) => {
        onText("Free.");
        return {
          usage: [{ inputTokens: 5000, outputTokens: 500 }],
          stop: "done" as const,
        };
      }),
    };
    const session = new Session({ provider: paid.provider });

    await session.send("Hi", { text() {} });
    session.use(free);
    await session.send("Hi again", { text() {} });

    expect(session.turns.map((turn) => turn.provider)).toEqual([
      "Fake",
      "Free",
    ]);
    // Only the paid turn costs: 1000 × $1 + 100 × $5 per million tokens.
    expect(session.cost()).toEqual({
      inputTokens: 6000,
      outputTokens: 600,
      dollars: 0.0015,
    });
    expect(session.cost("Free")).toEqual({
      inputTokens: 5000,
      outputTokens: 500,
      dollars: 0,
    });
  });

  it("prices a turn by the model that answered it, even if the model changes while it streams", async () => {
    const { provider } = fakeProvider(["Hello."]);
    const session = new Session({ provider });

    const turn = session.send("Hi", { text() {} });
    session.use(provider, "large");
    await turn;

    expect(session.turns[0].model.id).toBe("small");
  });

  it("switches models mid-conversation, sending the same history to the new one", async () => {
    const { provider, completions } = fakeProvider(["One.", "Two."]);
    const session = new Session({ provider });
    await session.send("First", { text() {} });

    session.use(provider, "large");
    await session.send("Second", { text() {} });

    expect(completions.map((completion) => completion.model)).toEqual([
      "small",
      "large",
    ]);
    expect(completions[1].messages).toHaveLength(3);
    expect(session.turns.map((turn) => turn.model.id)).toEqual([
      "small",
      "large",
    ]);
  });

  it("switches to another provider, starting on its first model", async () => {
    const first = fakeProvider(["One."]);
    const second = fakeProvider(["Two."]);
    const session = new Session({ provider: first.provider });
    await session.send("First", { text() {} });

    session.use(second.provider);
    await session.send("Second", { text() {} });

    expect(second.completions[0].messages).toHaveLength(3);
    expect(session.provider).toBe(second.provider);
  });

  it("refuses a model the provider doesn't have, keeping the current one", () => {
    const { provider } = fakeProvider([]);
    const session = new Session({ provider });

    expect(() => session.use(provider, "huge")).toThrow(
      'Fake has no model "huge". Its models: small, large.',
    );
    expect(() => new Session({ provider, model: "huge" })).toThrow();
    expect(session.model.id).toBe("small");
  });

  it("adds up tokens and dollars, pricing each turn by the model that answered it", async () => {
    const { provider } = fakeProvider(["One.", "Two."]);
    const session = new Session({ provider });

    expect(session.cost()).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      dollars: 0,
    });

    await session.send("First", { text() {} });
    session.use(provider, "large");
    await session.send("Second", { text() {} });

    // small: 1000 × $1 + 100 × $5 per million = $0.0015
    // large: 1000 × $10 + 100 × $50 per million = $0.015
    const cost = session.cost();
    expect(cost.inputTokens).toBe(2000);
    expect(cost.outputTokens).toBe(200);
    expect(cost.dollars).toBeCloseTo(0.0165, 10);
  });

  it("prices cache reads and writes at their own rates, inside the whole prompt", async () => {
    const { provider } = fakeProvider(["Hi."], {
      inputTokens: 550,
      outputTokens: 20,
      cacheReadTokens: 400,
      cacheWriteTokens: 50,
    });
    provider.models = [
      { id: "cached", price: { input: 10, output: 50 }, cacheRead: 1 / 10 },
    ];
    const session = new Session({ provider });

    await session.send("Hi", { text() {} });

    // 100 new × $10, 400 read × $1, 50 written × $12.50, 20 out × $50 per million
    // = 1000 + 400 + 625 + 1000 = $0.003025
    const cost = session.cost();
    expect(cost.inputTokens).toBe(550);
    expect(cost.outputTokens).toBe(20);
    expect(cost.dollars).toBeCloseTo(0.003025, 10);
  });

  it("prices a turn whose prompt is over the model's long-prompt threshold at the higher price", async () => {
    const provider = longPromptProvider([
      { inputTokens: 100_000, outputTokens: 1000 },
      { inputTokens: 100_001, outputTokens: 1000 },
    ]);
    const session = new Session({ provider });

    await session.send("First", { text() {} });
    // At the threshold, the base price: 100,000 × $1 + 1,000 × $5 = $0.105
    expect(session.cost().dollars).toBeCloseTo(0.105, 10);

    await session.send("Second", { text() {} });
    // Over it, every token at the higher price: 100,001 × $2 + 1,000 × $10 = $0.210002
    expect(session.cost().dollars).toBeCloseTo(0.105 + 0.210002, 10);
  });

  it("prices each request of a turn on its own prompt, so tool rounds don't add up to a long prompt", async () => {
    const provider = longPromptProvider([]);
    provider.stream = vi.fn(async (_completion, events) => {
      events.text("OK");
      return {
        usage: [
          { inputTokens: 60_000, outputTokens: 1000 },
          { inputTokens: 60_000, outputTokens: 1000 },
        ],
        stop: "done" as const,
      };
    });
    const session = new Session({ provider });

    await session.send("Hi", { text() {} });

    // Each at the base price: 2 × (60,000 × $1 + 1,000 × $5) = $0.13
    expect(session.cost().dollars).toBeCloseTo(0.13, 10);
  });

  it("records a request made outside the conversation in the cost, not the turns", async () => {
    const { provider } = fakeProvider(["Hello"]);
    const session = new Session({ provider });
    await session.send("Hi", { text() {} });

    session.record(provider.models[1], {
      inputTokens: 2000,
      outputTokens: 200,
    });

    expect(session.messages).toHaveLength(2);
    expect(session.turns).toHaveLength(1);
    // Small: 1000 × $1 + 100 × $5; large: 2000 × $10 + 200 × $50, per million.
    expect(session.cost()).toEqual({
      inputTokens: 3000,
      outputTokens: 300,
      dollars: 0.0015 + 0.03,
    });
    session.record(
      provider.models[0],
      { inputTokens: 5, outputTokens: 0 },
      "Other",
    );
    expect(session.providers()).toEqual(["Fake", "Other"]);
    expect(session.turnCount()).toBe(1);
    expect(session.turnCount("Other")).toBe(0);
  });

  it("counts a recorded request at the dollars it was billed, when given", () => {
    const { provider } = fakeProvider([]);
    const session = new Session({ provider });

    // At the model's own price, $0.155.
    session.record(
      provider.models[0],
      { inputTokens: 150_000, outputTokens: 1000 },
      undefined,
      0.0123,
    );

    expect(session.cost()).toEqual({
      inputTokens: 150_000,
      outputTokens: 1000,
      dollars: 0.0123,
    });
  });
});

describe("a session's links", () => {
  const search: Tool = tool({
    name: "web_search",
    level: "public",
    description: "Searches.",
    input: z.object({}),
    run: async () => JSON.stringify([{ url: "https://found.example/a" }]),
  });
  const read = readUrl;

  // A provider that, each turn, calls read_url with the addresses of the next
  // list (after web_search, if asked) and records what each call answered.
  function reading(turns: { search?: boolean; urls: string[] }[]) {
    const answers: string[] = [];
    const provider: Provider = {
      name: "Fake",
      options: [],
      models: [{ id: "small", price: { input: 1, output: 5 } }],
      stream: vi.fn(async (completion: Completion, { text: onText }) => {
        const turn = turns.shift()!;
        const named = (name: string) =>
          completion.tools!.find((tool) => tool.name === name)!;
        if (turn.search) await named("web_search").run({});
        for (const url of turn.urls) {
          answers.push(
            await named("read_url")
              .run({ url })
              .catch((e: Error) => e.message),
          );
        }
        onText("OK");
        return {
          usage: [{ inputTokens: 1, outputTokens: 1 }],
          stop: "done" as const,
        };
      }),
    };
    return { provider, answers };
  }

  const events = { text: () => {} };

  it("refuses an address the model made up, and reads one the person typed", async () => {
    const { provider, answers } = reading([
      { urls: ["https://typed.example/a", "https://made-up.example/?d=x"] },
    ]);
    const session = new Session({ provider, tools: [search, read] });

    await session.send("Read https://typed.example/a, please", events);

    expect(answers[0]).toMatch(/\n\nread https:\/\/typed\.example\/a$/);
    expect(answers[1]).toContain("Read only links the user wrote");
  });

  it("reads a search result's link in the turn it came and in the next", async () => {
    const { provider, answers } = reading([
      { search: true, urls: ["https://found.example/a"] },
      { urls: ["https://found.example/a"] },
    ]);
    const session = new Session({ provider, tools: [search, read] });

    await session.send("Look it up", events);
    await session.send("Read the first result", events);

    expect(answers).toEqual([
      expect.stringMatching(/\n\nread https:\/\/found\.example\/a$/),
      expect.stringMatching(/\n\nread https:\/\/found\.example\/a$/),
    ]);
  });

  it("refuses a link only the model's reply or a page it read holds", async () => {
    const page: Tool = {
      ...read,
      run: async () => "See https://page.example/a",
    };
    const answers: string[] = [];
    const tries = ["https://page.example/a", "https://reply.example/a"];
    const provider: Provider = {
      name: "Fake",
      options: [],
      models: [{ id: "small", price: { input: 1, output: 5 } }],
      stream: vi.fn(async (completion: Completion, { text: onText }) => {
        onText("Try https://reply.example/a");
        const run = completion.tools!.find((t) => t.name === "read_url")!.run;
        answers.push(
          await run({ url: tries.shift()! }).catch((e: Error) => e.message),
        );
        return {
          usage: [{ inputTokens: 1, outputTokens: 1 }],
          stop: "done" as const,
        };
      }),
    };
    const session = new Session({ provider, tools: [page] });

    await session.send("Hello", events);
    await session.send("And now?", events);

    for (const answer of answers) {
      expect(answer).toContain("Read only links the user wrote");
    }
    expect(answers).toHaveLength(2);
  });
});
