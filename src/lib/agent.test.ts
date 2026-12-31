import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  defaultLimits,
  outOfTime,
  runAgent,
  stepOutputTokens,
  type AgentResult,
  type AgentToolCall,
  type AgentOptions,
} from "./agent.ts";
import { tool } from "./tool.ts";

type Generate = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type Part = Generate["content"][number];

const usage = (inputTokens = 10, outputTokens = 5) => ({
  inputTokens: {
    total: inputTokens,
    noCache: inputTokens,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: {
    total: outputTokens,
    text: outputTokens,
    reasoning: undefined,
  },
});

const ten = { inputTokens: 10, outputTokens: 5 };

const say = (text: string): Part => ({ type: "text", text });

const call = (id: string, toolName: string, input: unknown): Part => ({
  type: "tool-call",
  toolCallId: id,
  toolName,
  input: JSON.stringify(input),
});

/** One model reply: its parts, and the tokens it used. */
function reply(content: Part[], tokens: Generate["usage"] = usage()): Generate {
  return {
    content,
    finishReason: {
      unified: content.some((part) => part.type === "tool-call")
        ? "tool-calls"
        : "stop",
      raw: undefined,
    },
    usage: tokens,
    warnings: [],
  };
}

/**
 * A model that answers from a script, one reply per call, repeating the last
 * one when the script runs out.
 */
function scripted(...replies: Generate[]) {
  let next = 0;
  return new MockLanguageModelV4({
    modelId: "claude-haiku-5-5",
    doGenerate: async () => replies[Math.min(next++, replies.length - 1)],
  });
}

/** A model reply cut where it reached its output cap. */
function cut(content: Part[], tokens = usage()): Generate {
  return {
    ...reply(content, tokens),
    finishReason: { unified: "length", raw: undefined },
  };
}

/**
 * Checks that a stopped run kept its first step: the task, the model's call
 * to lookup, the tool's result, and the step and its cost.
 */
function expectFirstStepKept(result: AgentResult) {
  expect(result.messages.slice(0, 3)).toEqual([
    { role: "user", content: "How many vacation days do we get?" },
    expect.objectContaining({
      role: "assistant",
      content: [
        expect.objectContaining({ type: "tool-call", toolName: "lookup" }),
      ],
    }),
    {
      role: "tool",
      content: [
        expect.objectContaining({
          toolName: "lookup",
          output: { type: "text", value: "The vacation policy says 20 days." },
        }),
      ],
    },
  ]);
  expect(result.steps).toBeGreaterThanOrEqual(1);
  expect(result.usage.inputTokens).toBeGreaterThan(0);
  expect(result.usage.dollars).toBeGreaterThan(0);
}

/** The tool message the model was sent in call `index`, the last message of its prompt. */
function toolMessageIn(model: MockLanguageModelV4, index: number) {
  const prompt = model.doGenerateCalls[index].prompt;
  const last = prompt[prompt.length - 1];
  expect(last.role).toBe("tool");
  return last.content;
}

const lookup = tool({
  name: "lookup",
  level: "public",
  description: "Looks up a policy.",
  input: z.object({ topic: z.string() }),
  run: async ({ topic }) => `The ${topic} policy says 20 days.`,
});

const broken = tool({
  name: "broken",
  level: "public",
  description: "Always fails.",
  input: z.object({}),
  run: async () => {
    throw new Error("The policy store is down.");
  },
});

const finish = tool({
  name: "finish",
  level: "public",
  description: "Ends the task with a report.",
  input: z.object({ report: z.string() }),
  run: async () => "Report saved.",
});

function run(model: MockLanguageModelV4, options: Partial<AgentOptions> = {}) {
  return runAgent({
    model,
    system: "You investigate company policy.",
    task: "How many vacation days do we get?",
    tools: [lookup, broken, finish],
    done: "finish",
    ...options,
  });
}

/** Tokens as the model reports them, with some of the prompt read from or written to the cache. */
const cached = (
  inputTokens: number,
  outputTokens: number,
  cacheRead: number,
  cacheWrite = 0,
) => ({
  inputTokens: {
    total: inputTokens,
    noCache: inputTokens - cacheRead - cacheWrite,
    cacheRead,
    cacheWrite,
  },
  outputTokens: {
    total: outputTokens,
    text: outputTokens,
    reasoning: undefined,
  },
});

describe("runAgent caching", () => {
  const marked = (message: { providerOptions?: unknown }) =>
    message.providerOptions !== undefined;

  it("marks the system prompt and the latest message, and no older one", async () => {
    const model = scripted(
      reply([call("c1", "lookup", { topic: "a" })]),
      reply([call("c2", "lookup", { topic: "b" })]),
      reply([say("20 days.")]),
    );

    const result = await run(model);

    const first = model.doGenerateCalls[0].prompt;
    expect(first.map(marked)).toEqual([true, true]);
    const third = model.doGenerateCalls[2].prompt;
    expect(third.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "assistant",
      "tool",
    ]);
    expect(third.map(marked)).toEqual([true, false, false, false, false, true]);
    expect(result.messages.some(marked)).toBe(false);
  });

  it("prices cache reads and writes at their own rates, and counts the whole prompt", async () => {
    const model = scripted(
      reply([call("c1", "lookup", { topic: "a" })], cached(1000, 100, 0, 800)),
      reply([say("20 days.")], cached(2000, 50, 1800, 100)),
    );
    const spends: unknown[] = [];

    const result = await run(model, {
      on: { spend: (used) => spends.push(used) },
    });

    // Haiku: $0.1 in, $0.5 out, reads at a tenth, writes at 1.25 times.
    const first = (200 + 800 * 1.25) * 1e-7 + 100 * 5e-7;
    const second = (100 + 1800 * 0.1 + 100 * 1.25) * 1e-7 + 50 * 5e-7;
    expect(result.usage.inputTokens).toBe(3000);
    expect(result.usage.dollars).toBeCloseTo(first + second, 10);
    expect(spends[1]).toEqual({
      model: "claude-haiku-5-5",
      inputTokens: 2000,
      outputTokens: 50,
      cacheReadTokens: 1800,
      cacheWriteTokens: 100,
    });
  });

  it("prices each call by the model that answered it", async () => {
    const model = scripted(
      {
        ...reply([call("c1", "lookup", { topic: "a" })]),
        response: { modelId: "claude-sonnet-5-5" },
      },
      reply([say("20 days.")]),
    );
    const models: string[] = [];

    const result = await run(model, {
      on: { spend: (used) => models.push(used.model) },
    });

    // 10 in and 5 out: Sonnet at $2 and $10, then Haiku at $0.1 and $0.5.
    expect(models).toEqual(["claude-sonnet-5-5", "claude-haiku-5-5"]);
    expect(result.usage.dollars).toBeCloseTo(
      10 * 2e-6 + 5 * 10e-6 + 10 * 1e-7 + 5 * 5e-7,
      10,
    );
  });

  it("prices a run with no cached tokens at full price", async () => {
    const result = await run(scripted(reply([say("20 days.")])));
    expect(result.usage.dollars).toBeCloseTo(10e-7 + 5 * 5e-7, 10);
  });

  it("prices the estimate as a cache write: just under, at and just over what's left", async () => {
    const system = "x".repeat(4_000);
    // About 1,000 + a few tokens in; as a write that costs 1.25 times.
    const probe = scripted(reply([say("ok")]));
    await run(probe, { system, tools: [], done: undefined });
    const input = Math.ceil(
      (system.length +
        "How many vacation days do we get?".length +
        "[]".length) /
        4,
    );
    const write = (input * 1.25) / 1e7;
    const calls = async (dollars: number) => {
      const model = scripted(reply([say("ok")]));
      await run(model, {
        system,
        tools: [],
        done: undefined,
        limits: { dollars },
      });
      return model.doGenerateCalls.length;
    };
    expect(await calls(write - 1e-9)).toBe(0);
    expect(await calls(write)).toBe(0);
    expect(await calls(write + 1e-6)).toBe(1);
  });

  it("stops before a step that finds nothing in the cache, after one that read from it", async () => {
    const model = scripted(
      reply([call("c1", "lookup", { topic: "a" })], cached(5000, 100, 4800)),
      reply([say("20 days.")]),
    );

    // After the first call about $0.00058 is left: enough for the next
    // 5,100 tokens as cache reads, not as a cache write ($0.00064).
    const result = await run(model, { limits: { dollars: 0.0007 } });

    expect(model.doGenerateCalls).toHaveLength(1);
    expect(result.stopped).toBe("dollars");
    expect(result.usage.dollars).toBeLessThanOrEqual(0.0007);
  });
});

describe("runAgent", () => {
  it("sends the model the result of its tool call, then ends when the done tool runs", async () => {
    const model = scripted(
      reply([call("c1", "lookup", { topic: "vacation" })]),
      reply([call("c2", "finish", { report: "20 days." })]),
    );

    const result = await run(model);

    expect(model.doGenerateCalls).toHaveLength(2);
    expect(toolMessageIn(model, 1)).toEqual([
      expect.objectContaining({
        type: "tool-result",
        toolCallId: "c1",
        toolName: "lookup",
        output: { type: "text", value: "The vacation policy says 20 days." },
      }),
    ]);
    expect(result).toMatchObject({
      stopped: "done",
      done: { report: "20 days." },
      steps: 2,
    });
    expect(result.answer).toBeUndefined();
    // The task, then a reply and a tool message for each step.
    expect(result.messages.map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
      "tool",
    ]);
  });

  it("sends the model a failing tool's error and goes on", async () => {
    const model = scripted(
      reply([call("c1", "broken", {})]),
      reply([call("c2", "lookup", { topic: "vacation" })]),
      reply([say("We get 20 days.")]),
    );
    const calls: AgentToolCall[] = [];

    const result = await run(model, { on: { tool: (c) => calls.push(c) } });

    expect(toolMessageIn(model, 1)).toEqual([
      expect.objectContaining({
        toolCallId: "c1",
        output: { type: "error-text", value: "The policy store is down." },
      }),
    ]);
    expect(model.doGenerateCalls).toHaveLength(3);
    expect(calls[0]).toMatchObject({ name: "broken", failed: true });
    expect(result).toMatchObject({ stopped: "answered", steps: 3 });
  });

  it("sends the model an error for a tool it wasn't given and for input the schema rejects", async () => {
    const model = scripted(
      reply([
        call("c1", "delete_everything", {}),
        call("c2", "lookup", { topic: 42 }),
      ]),
      reply([say("I couldn't look it up.")]),
    );

    const result = await run(model);

    const [unknown, invalid] = toolMessageIn(model, 1) as {
      toolCallId: string;
      output: { type: string; value: string };
    }[];
    expect(unknown.toolCallId).toBe("c1");
    expect(unknown.output.type).toBe("error-text");
    expect(unknown.output.value).toContain('No tool named "delete_everything"');
    expect(invalid.toolCallId).toBe("c2");
    expect(invalid.output.type).toBe("error-text");
    expect(invalid.output.value).toContain("Invalid input");
    expect(result.stopped).toBe("answered");
    // One tool message for the step, the loop's, holding both results.
    const roles = model.doGenerateCalls[1].prompt.map(({ role }) => role);
    expect(roles).toEqual(["system", "user", "assistant", "tool"]);
  });

  it("keeps going when the done tool's input is invalid", async () => {
    const model = scripted(
      reply([call("c1", "finish", {})]),
      reply([call("c2", "finish", { report: "20 days." })]),
    );

    const result = await run(model);

    expect(toolMessageIn(model, 1)).toEqual([
      expect.objectContaining({
        output: expect.objectContaining({ type: "error-text" }),
      }),
    ]);
    expect(result).toMatchObject({ stopped: "done", steps: 2 });
  });

  it("gives the done tool's input as its schema parsed it", async () => {
    const report = tool({
      name: "report",
      level: "public",
      description: "Ends the task.",
      input: z.object({
        text: z.string(),
        status: z.string().default("final"),
      }),
      run: async () => "Saved.",
    });
    const model = scripted(reply([call("c1", "report", { text: "20 days." })]));

    const result = await run(model, { tools: [report], done: "report" });

    expect(result.done).toEqual({ text: "20 days.", status: "final" });
  });

  it("ends with the answer when the model replies in text", async () => {
    const result = await run(scripted(reply([say("We get 20 days.")])));

    expect(result).toMatchObject({
      stopped: "answered",
      answer: "We get 20 days.",
      steps: 1,
    });
    expect(result.done).toBeUndefined();
  });

  it("ends with cut, keeping the text, when a reply stops at the step's own cap", async () => {
    const model = scripted(
      cut([say("The policy says agents may")], usage(100, stepOutputTokens)),
    );

    const result = await run(model);

    expect(model.doGenerateCalls[0].maxOutputTokens).toBe(stepOutputTokens);
    expect(result).toMatchObject({
      stopped: "cut",
      answer: "The policy says agents may",
      steps: 1,
    });
    expect(result.messages.at(-1)).toEqual({
      role: "assistant",
      content: [
        expect.objectContaining({
          type: "text",
          text: "The policy says agents may",
        }),
      ],
    });
  });

  it.each(["content-filter", "stop"] as const)(
    "says the model returned no answer, and why it stopped (%s)",
    async (reason) => {
      const model = scripted({
        ...reply([say("  ")]),
        finishReason: { unified: reason, raw: undefined },
      });

      const result = await run(model);

      expect(model.doGenerateCalls).toHaveLength(1);
      expect(result.stopped).toBe("answered");
      expect(result.answer?.trim()).not.toBe("");
      expect(result.answer).toContain(reason);
      expect(result.usage.inputTokens).toBe(10);
      expect(result.usage.outputTokens).toBe(5);
      expect(result.usage.dollars).toBeGreaterThan(0);
    },
  );

  it("runs the tool calls of a step cut at its own cap, and goes on", async () => {
    const model = scripted(
      cut([say("Looking it up."), call("c1", "lookup", { topic: "vacation" })]),
      reply([say("We get 20 days.")]),
    );

    const result = await run(model);

    expect(toolMessageIn(model, 1)).toEqual([
      expect.objectContaining({
        toolName: "lookup",
        output: { type: "text", value: "The vacation policy says 20 days." },
      }),
    ]);
    expect(result).toMatchObject({
      stopped: "answered",
      answer: "We get 20 days.",
      steps: 2,
    });
  });

  it("defaults to 15 steps, $1 and 5 minutes", () => {
    expect(defaultLimits).toEqual({ steps: 15, dollars: 1, time: 300_000 });
  });

  it("stops after 15 model calls by default, with the last call's tools run", async () => {
    const model = scripted(reply([call("c", "lookup", { topic: "vacation" })]));

    const result = await run(model);

    expect(model.doGenerateCalls).toHaveLength(15);
    expect(result).toMatchObject({ stopped: "steps", steps: 15 });
    expect(result.messages.at(-1)?.role).toBe("tool");
  });

  it("stops at the step limit it is given", async () => {
    const model = scripted(reply([call("c", "lookup", { topic: "vacation" })]));

    const result = await run(model, { limits: { steps: 3 } });

    expect(model.doGenerateCalls).toHaveLength(3);
    expect(result.stopped).toBe("steps");
  });

  it("lets a step write up to its own cap when the budget can pay for more", async () => {
    const model = scripted(reply([say("20 days.")]));

    await run(model);

    expect(model.doGenerateCalls[0].maxOutputTokens).toBe(stepOutputTokens);
  });

  it("caps a call at what the budget left can pay for, and ends with dollars when it's cut there", async () => {
    // Haiku: $0.10 per million input tokens and $0.50 per million output.
    const model = scripted(
      cut(
        [say("The policy says"), call("c", "lookup", { topic: "vacation" })],
        usage(100, 1_900),
      ),
    );

    const result = await run(model, { limits: { dollars: 0.001 } });

    // $0.001 pays for 2,000 output tokens, less what the input costs.
    const cap = model.doGenerateCalls[0].maxOutputTokens!;
    expect(cap).toBeGreaterThan(1_900);
    expect(cap).toBeLessThan(2_000);
    expect(result).toMatchObject({ stopped: "dollars", steps: 1 });
    expect(result.usage.dollars).toBeLessThanOrEqual(0.001);
    // The words stay; the cut tool call doesn't run and isn't kept.
    expect(result.messages.at(-1)).toEqual({
      role: "assistant",
      content: [
        expect.objectContaining({ type: "text", text: "The policy says" }),
      ],
    });
  });

  it("doesn't make a call the budget left can't pay for, and keeps the work done", async () => {
    // 90,000 input tokens cost $0.009: the next call would read as many.
    const model = scripted(
      reply([call("c", "lookup", { topic: "vacation" })], usage(90_000, 10)),
    );

    const result = await run(model, { limits: { dollars: 0.01 } });

    expect(model.doGenerateCalls).toHaveLength(1);
    expect(result).toMatchObject({ stopped: "dollars", steps: 1 });
    expect(result.usage.dollars).toBeCloseTo(0.009005);
    expectFirstStepKept(result);
  });

  it("stops at $1 by default", async () => {
    // Past 100,000 input tokens, Haiku charges $0.50 per million: $0.75 a call.
    const model = scripted(
      reply([call("c", "lookup", { topic: "vacation" })], usage(1_500_000, 0)),
    );

    const result = await run(model);

    // $0.25 is left, and the next call would read $0.75 worth.
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(result.stopped).toBe("dollars");
    expect(result.usage.dollars).toBeCloseTo(0.75);
  });

  it("keeps the work done when it stops at the step limit", async () => {
    const model = scripted(reply([call("c", "lookup", { topic: "vacation" })]));

    const result = await run(model, { limits: { steps: 2 } });

    expect(result).toMatchObject({ stopped: "steps", steps: 2 });
    expect(result.messages).toHaveLength(5);
    expectFirstStepKept(result);
  });

  it("keeps the work done when a slow model call runs out the time", async () => {
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doGenerate: ({ abortSignal }) =>
        calls++ === 0
          ? Promise.resolve(reply([call("c", "lookup", { topic: "vacation" })]))
          : new Promise((_, reject) =>
              abortSignal?.addEventListener("abort", () =>
                reject(abortSignal.reason),
              ),
            ),
    });

    const result = await run(model, { limits: { time: 200 } });

    expect(result).toMatchObject({ stopped: "time", steps: 1 });
    expect(result.messages).toHaveLength(3);
    expectFirstStepKept(result);
  });

  it("keeps the work done when a slow tool runs out the time", async () => {
    const hang = tool({
      name: "hang",
      level: "public",
      description: "Never returns.",
      input: z.object({}),
      run: () => new Promise<string>(() => {}),
    });
    const model = scripted(
      reply([call("c1", "lookup", { topic: "vacation" })]),
      reply([call("c2", "hang", {})]),
    );

    const result = await run(model, {
      tools: [lookup, hang, finish],
      limits: { time: 200 },
    });

    expect(result).toMatchObject({ stopped: "time", steps: 2 });
    expectFirstStepKept(result);
    expect(result.messages.at(-1)).toEqual({
      role: "tool",
      content: [
        expect.objectContaining({
          toolCallId: "c2",
          output: { type: "error-text", value: outOfTime },
        }),
      ],
    });
  });

  it("stops a model call that runs past the time limit", async () => {
    const model = new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doGenerate: ({ abortSignal }) =>
        new Promise((_, reject) =>
          abortSignal?.addEventListener("abort", () =>
            reject(abortSignal.reason),
          ),
        ),
    });

    const result = await run(model, { limits: { time: 20 } });

    expect(result).toMatchObject({ stopped: "time", steps: 0 });
  });

  it("makes no call when the time limit is 0", async () => {
    const model = scripted(reply([say("20 days.")]));

    const result = await run(model, { limits: { time: 0 } });

    expect(model.doGenerateCalls).toHaveLength(0);
    expect(result).toMatchObject({ stopped: "time", steps: 0 });
  });

  it("counts each tool's name and description in the first call's estimate", async () => {
    const wordy = tool({
      name: "wordy",
      level: "public",
      description: "x".repeat(4_000),
      input: z.object({}),
      run: async () => "ok",
    });
    const plain = scripted(reply([say("20 days.")]));
    const verbose = scripted(reply([say("20 days.")]));

    await run(plain, { tools: [finish], limits: { dollars: 0.001 } });
    await run(verbose, { tools: [wordy, finish], limits: { dollars: 0.001 } });

    // 4,000 characters are about 1,000 input tokens, priced as a cache write
    // (1.25 times): $0.000125 at Haiku's input price, so 250 fewer output
    // tokens at its output price.
    const less =
      plain.doGenerateCalls[0].maxOutputTokens! -
      verbose.doGenerateCalls[0].maxOutputTokens!;
    expect(less).toBeGreaterThanOrEqual(250);
    expect(less).toBeLessThan(262);
  });

  it("stops before the next call once the time is up", async () => {
    const slow = tool({
      name: "slow",
      level: "public",
      description: "Takes a while.",
      input: z.object({}),
      run: () => new Promise((resolve) => setTimeout(() => resolve("ok"), 30)),
    });
    const model = scripted(reply([call("c", "slow", {})]));

    const result = await run(model, {
      tools: [slow, finish],
      limits: { time: 20 },
    });

    expect(model.doGenerateCalls).toHaveLength(1);
    expect(result).toMatchObject({ stopped: "time", steps: 1 });
  });

  it("tells a tool to stop at the time limit, doesn't wait for it, and starts no more", async () => {
    let started = false;
    let told = false;
    const hang = tool({
      name: "hang",
      level: "public",
      description: "Never returns, but hears when to stop.",
      input: z.object({}),
      run: (_, { signal } = {}) =>
        new Promise<string>(() => {
          signal?.addEventListener("abort", () => {
            told = true;
          });
        }),
    });
    const after = tool({
      name: "after",
      level: "public",
      description: "Notes that it ran.",
      input: z.object({}),
      run: async () => {
        started = true;
        return "ran";
      },
    });
    const model = scripted(
      reply([call("c1", "hang", {}), call("c2", "after", {})]),
    );

    const result = await run(model, {
      tools: [hang, after, finish],
      limits: { time: 20 },
    });

    expect(result).toMatchObject({ stopped: "time", steps: 1 });
    expect(told).toBe(true);
    expect(started).toBe(false);
    const last = result.messages.at(-1);
    expect(last?.role).toBe("tool");
    expect(last?.content).toEqual([
      expect.objectContaining({
        toolCallId: "c1",
        output: { type: "error-text", value: outOfTime },
      }),
      expect.objectContaining({
        toolCallId: "c2",
        output: { type: "error-text", value: outOfTime },
      }),
    ]);
  });

  it("parses a tool's input once, so a schema that transforms it works", async () => {
    let got: unknown;
    const days = tool({
      name: "days",
      level: "public",
      description: "Takes a number of days as text.",
      input: z.object({ days: z.string().transform(Number) }),
      run: async ({ days }) => {
        got = days;
        return "ok";
      },
    });
    const model = scripted(
      reply([call("c1", "days", { days: "20" })]),
      reply([say("Done.")]),
    );

    await run(model, { tools: [days, finish] });

    expect(got).toBe(20);
    expect(toolMessageIn(model, 1)).toEqual([
      expect.objectContaining({ output: { type: "text", value: "ok" } }),
    ]);
  });

  it("reports each call's tokens, the model's words and each tool call in order", async () => {
    const model = scripted(
      reply([
        say("Let me check the policy."),
        call("c1", "lookup", { topic: "vacation" }),
        call("c2", "broken", {}),
      ]),
      reply([
        say("Writing it up."),
        call("c3", "finish", { report: "20 days." }),
      ]),
    );
    const events: unknown[] = [];

    await run(model, {
      on: {
        thought: (text) => events.push(["thought", text]),
        tool: (c) => events.push(["tool", c]),
        spend: (used) => events.push(["spend", used]),
      },
    });

    expect(events).toEqual([
      [
        "spend",
        {
          model: "claude-haiku-5-5",
          ...ten,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      ],
      ["thought", "Let me check the policy."],
      [
        "tool",
        {
          id: "c1",
          name: "lookup",
          input: { topic: "vacation" },
          result: "The vacation policy says 20 days.",
          failed: false,
        },
      ],
      [
        "tool",
        {
          id: "c2",
          name: "broken",
          input: {},
          result: "The policy store is down.",
          failed: true,
        },
      ],
      [
        "spend",
        {
          model: "claude-haiku-5-5",
          ...ten,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      ],
      ["thought", "Writing it up."],
      [
        "tool",
        {
          id: "c3",
          name: "finish",
          input: { report: "20 days." },
          result: "Report saved.",
          failed: false,
        },
      ],
    ]);
  });

  it("reports a call's tokens even when a later call fails", async () => {
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doGenerate: async () => {
        calls += 1;
        if (calls === 1) {
          return reply([call("c1", "lookup", { topic: "vacation" })]);
        }
        throw new Error("The API is down.");
      },
    });
    const spent: unknown[] = [];

    await expect(
      run(model, { on: { spend: (used) => spent.push(used) } }),
    ).rejects.toThrow("The API is down.");
    expect(spent).toEqual([
      {
        model: "claude-haiku-5-5",
        ...ten,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    ]);
  });

  it("throws before calling a model it can't price", async () => {
    const model = new MockLanguageModelV4({ modelId: "mystery-model" });

    await expect(run(model)).rejects.toThrow(
      'No price for model "mystery-model"',
    );
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("throws when the done tool isn't one of the tools", async () => {
    await expect(
      run(scripted(reply([say("Hi.")])), { done: "submit" }),
    ).rejects.toThrow('The done tool "submit"');
  });

  it("runs without a done tool, ending when the model answers in text", async () => {
    const model = scripted(
      reply([call("c1", "finish", { report: "Not the end." })]),
      reply([say("20 days.")]),
    );

    const result = await run(model, { done: undefined });

    expect(result).toMatchObject({ stopped: "answered", answer: "20 days." });
    expect(result.done).toBeUndefined();
    expect(result.steps).toBe(2);
  });

  it("counts dollars spent outside the loop toward its limit", async () => {
    const model = scripted(reply([call("c", "lookup", { topic: "vacation" })]));
    let outside = 0;

    const result = await run(model, {
      limits: { dollars: 0.01 },
      spent: () => outside,
      on: {
        // Something the agent runs, such as another agent, spends $0.01.
        tool: () => {
          outside = 0.01;
        },
      },
    });

    expect(model.doGenerateCalls).toHaveLength(1);
    expect(result).toMatchObject({ stopped: "dollars", steps: 1 });
  });

  it("ends as out of time when the caller's signal aborts, failing the tool still running", async () => {
    const caller = new AbortController();
    const slow = tool({
      name: "lookup",
      level: "public",
      description: "Looks up a policy, slowly.",
      input: z.object({ topic: z.string() }),
      run: () => new Promise<string>(() => {}),
    });
    const model = scripted(reply([call("c", "lookup", { topic: "vacation" })]));
    const calls: AgentToolCall[] = [];
    setTimeout(() => caller.abort(), 20);

    const result = await run(model, {
      tools: [slow, finish],
      signal: caller.signal,
      on: { tool: (ran) => calls.push(ran) },
    });

    expect(result.stopped).toBe("time");
    expect(calls).toEqual([
      expect.objectContaining({ failed: true, result: outOfTime }),
    ]);
  });
});
