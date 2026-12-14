import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  defaultLimits,
  outOfTime,
  runAgent,
  type AgentToolCall,
  type AgentOptions,
} from "./agent.ts";
import { tool } from "./tools.ts";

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

const say = (text: string): Part => ({ type: "text", text });

const call = (id: string, toolName: string, input: unknown): Part => ({
  type: "tool-call",
  toolCallId: id,
  toolName,
  input: JSON.stringify(input),
});

/** One model reply: its parts, and the tokens it used. */
function reply(content: Part[], tokens = usage()): Generate {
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

/** The tool message the model was sent in call `index`, the last message of its prompt. */
function toolMessageIn(model: MockLanguageModelV4, index: number) {
  const prompt = model.doGenerateCalls[index].prompt;
  const last = prompt[prompt.length - 1];
  expect(last.role).toBe("tool");
  return last.content;
}

const lookup = tool({
  name: "lookup",
  description: "Looks up a policy.",
  input: z.object({ topic: z.string() }),
  run: async ({ topic }) => `The ${topic} policy says 20 days.`,
});

const broken = tool({
  name: "broken",
  description: "Always fails.",
  input: z.object({}),
  run: async () => {
    throw new Error("The policy store is down.");
  },
});

const finish = tool({
  name: "finish",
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

  it("stops once the run has spent its dollars", async () => {
    // Haiku: $0.50 per million output tokens, so $0.10 a call.
    const model = scripted(
      reply([call("c", "lookup", { topic: "vacation" })], usage(0, 200_000)),
    );

    const result = await run(model, { limits: { dollars: 0.25 } });

    // $0.10, $0.20, then $0.30 is over the limit.
    expect(model.doGenerateCalls).toHaveLength(3);
    expect(result.stopped).toBe("dollars");
    expect(result.usage.outputTokens).toBe(600_000);
    expect(result.usage.dollars).toBeCloseTo(0.3);
  });

  it("stops at $1 by default", async () => {
    const model = scripted(
      reply([call("c", "lookup", { topic: "vacation" })], usage(0, 1_000_000)),
    );

    const result = await run(model);

    // $0.50 a call: the second reaches $1.
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(result.stopped).toBe("dollars");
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

  it("stops before the next call once the time is up", async () => {
    const slow = tool({
      name: "slow",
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

  it("cuts off a tool that never returns at the time limit, and starts no more", async () => {
    let started = false;
    const hang = tool({
      name: "hang",
      description: "Never returns.",
      input: z.object({}),
      run: () => new Promise<string>(() => {}),
    });
    const after = tool({
      name: "after",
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

  it("reports the model's words and each tool call in order", async () => {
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
      },
    });

    expect(events).toEqual([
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
});
