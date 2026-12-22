import { MemorySaver } from "@langchain/langgraph";
import { MockLanguageModelV4 } from "ai/test";
import { beforeAll, describe, expect, it } from "vitest";

import { query } from "./db.ts";
import { indexKnowledge } from "./knowledge.ts";
import { dollarsOf, maxModelCalls, researchModel } from "./research-agent.ts";
import { researchOnLangGraph } from "./research-langgraph.ts";
import { traced, withTrace } from "./tracing.ts";

// Building the index takes a while when every test file runs at once.
beforeAll(() => indexKnowledge().then(() => undefined), 30_000);

type Generate = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type Part = Generate["content"][number];

let ids = 0;
const call = (toolName: string, input: unknown): Part => ({
  type: "tool-call",
  toolCallId: `call-${++ids}`,
  toolName,
  input: JSON.stringify(input),
});
const say = (text: string): Part => ({ type: "text", text });

/** Answers from a script, one entry a call, repeating the last. An error is thrown. */
function scripted(...script: (Part[] | Error)[]) {
  let next = 0;
  return new MockLanguageModelV4({
    modelId: researchModel,
    doGenerate: async () => {
      const content = script[Math.min(next++, script.length - 1)];
      if (content instanceof Error) throw content;
      return {
        content,
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: {
            total: 1_000,
            noCache: 600,
            cacheRead: 400,
            cacheWrite: 0,
          },
          outputTokens: { total: 50, text: 50, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}

const callUsage = {
  inputTokens: 1_000,
  outputTokens: 50,
  cacheReadTokens: 400,
  cacheWriteTokens: 0,
};

const plan = [say("Look up vendor onboarding.")];
const read = call("read_url", {
  url: "knowledge://policies/vendor-onboarding",
});
const saved = {
  claim: "Finance checks the vendor.",
  source: "Vendor onboarding",
};
const later = {
  claim: "The budget owner approves.",
  source: "Vendor onboarding",
};
const save = call("save_finding", saved);
const done = [say("Every claim is saved.")];
const report = [call("write_report", { report: "Finance checks first." })];

/** Starts a run on a topic, or continues it, under one thread and saver. */
function run(saver = new MemorySaver()) {
  const go = (
    model: MockLanguageModelV4,
    given: {
      resume?: boolean;
      topic?: "vendor" | "theft";
      thread?: string;
    } = {},
  ) =>
    researchOnLangGraph({
      topic: "vendor",
      thread: "one",
      model,
      saver,
      ...given,
    });
  const state = async () =>
    (await saver.getTuple({ configurable: { thread_id: "one" } }))!.checkpoint
      .channel_values as { notebook: { findings: unknown[] } };
  return { go, state };
}

/** The roles of each request's messages, after the system prompt. */
const lastRoles = (model: MockLanguageModelV4) =>
  model.doGenerateCalls.map(({ prompt }) => prompt.at(-1)!.role);

describe("researchOnLangGraph", () => {
  it("plans, researches and writes, with the same tools in every request", async () => {
    const model = scripted(plan, [read, save], done, report);
    const result = await run().go(model);

    expect(result).toMatchObject({
      report: "Finance checks first.",
      findings: [saved],
      usage: { modelCalls: 4, inputTokens: 4_000, cacheReadTokens: 1_600 },
    });
    expect(result.toolCalls.map(({ name }) => name)).toEqual([
      "read_url",
      "save_finding",
      "write_report",
    ]);
    // The API refuses Claude's earlier thinking when the tools change.
    const [first, ...others] = model.doGenerateCalls;
    expect(first.tools).toHaveLength(4);
    for (const { tools } of others) expect(tools).toEqual(first.tools);
    expect(model.doGenerateCalls.map(({ toolChoice }) => toolChoice)).toEqual([
      { type: "none" },
      { type: "auto" },
      { type: "auto" },
      { type: "tool", toolName: "write_report" },
    ]);
    expect(lastRoles(model)).toEqual(["user", "user", "tool", "user"]);
  });

  it("keeps what was saved before a failed call, and resumes without repeating it", async () => {
    const { go, state } = run();
    const broken = scripted(plan, [read, save], new Error("overloaded"));
    await expect(go(broken)).rejects.toThrow("overloaded");
    expect((await state()).notebook.findings).toEqual([saved]);

    // Cites the document read before the failure, without reading it again.
    const model = scripted([call("save_finding", later)], done, report);
    const result = await go(model, { resume: true });

    expect(result.findings).toEqual([saved, later]);
    expect(result.toolCalls.map(({ name, failed }) => [name, failed])).toEqual([
      ["read_url", false],
      ["save_finding", false],
      ["save_finding", false],
      ["write_report", false],
    ]);
    expect(result.usage).toEqual({
      modelCalls: 5,
      inputTokens: 5_000,
      outputTokens: 250,
      cacheReadTokens: 2_000,
      cacheWriteTokens: 0,
    });
    expect(result.dollars).toBeCloseTo(
      dollarsOf(researchModel, Array(5).fill(callUsage)),
      12,
    );
    expect(lastRoles(model)).toEqual(["tool", "tool", "user"]);
  });

  it("makes at most 12 model calls and still writes the report", async () => {
    const model = new MockLanguageModelV4({
      modelId: researchModel,
      doGenerate: async (options) => {
        const choice = options.toolChoice?.type;
        const content =
          choice === "tool"
            ? report
            : choice === "none"
              ? plan
              : [
                  call("read_url", {
                    url: "knowledge://policies/vendor-onboarding",
                  }),
                  call("save_finding", saved),
                ];
        return (await scripted(content).doGenerate(options)) as Generate;
      },
    });
    const result = await run().go(model);
    expect(model.doGenerateCalls).toHaveLength(maxModelCalls);
    expect(result.usage.modelCalls).toBe(maxModelCalls);
    expect(result.report).toBe("Finance checks first.");
    expect(lastRoles(model)).not.toContain("assistant");
  });

  it("counts the calls before a failure toward the 12", async () => {
    const { go } = run();
    const again = () => [read, save];
    const broken = scripted(
      plan,
      ...Array.from({ length: 5 }, again),
      new Error("overloaded"),
    );
    await expect(go(broken)).rejects.toThrow("overloaded");

    const model = scripted(...Array.from({ length: 5 }, again), report);
    const result = await go(model, { resume: true });
    expect(model.doGenerateCalls).toHaveLength(6);
    expect(result.usage.modelCalls).toBe(maxModelCalls);
    expect(result.report).toBe("Finance checks first.");
  });

  it("hands an unknown tool and invalid input back as errors, and logs both", async () => {
    const model = scripted(
      plan,
      [
        call("read_document", { path: "x" }),
        call("write_report", { report: "Too soon." }),
        call("search", { query: 5 }),
        read,
        save,
      ],
      done,
      report,
    );
    const result = await run().go(model);
    expect(result.toolCalls.map(({ name, failed }) => [name, failed])).toEqual([
      ["read_document", true],
      ["write_report", true],
      ["search", true],
      ["read_url", false],
      ["save_finding", false],
      ["write_report", false],
    ]);
    expect(result.report).toBe("Finance checks first.");

    const answers = model.doGenerateCalls[2].prompt.at(-1)!;
    expect(answers.role).toBe("tool");
    expect(JSON.stringify(answers.content)).toContain(
      'No tool named \\"read_document\\"',
    );
    expect(JSON.stringify(answers.content)).toContain("Invalid input");
    // One answer for each call: the API refuses a request with any other number.
    expect(answers.content).toHaveLength(5);
  });

  it("ends without a report, or a call for one, when nothing was saved", async () => {
    const model = scripted(plan, done);
    const result = await run().go(model);
    expect(result.report).toBeUndefined();
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("goes on when the model answers with nothing", async () => {
    const model = scripted([], [read, save], [], report);
    expect((await run().go(model)).report).toBe("Finance checks first.");
    expect(lastRoles(model)).not.toContain("assistant");
  });

  // A kill can land after a step's writes are saved and before its checkpoint
  // is. Put 1 saves the question, and each later one a step.
  it.each([2, 3, 4, 5, 6])(
    "finishes a run cut off while saving checkpoint %i",
    async (cut) => {
      const saver = new MemorySaver();
      const put = saver.put.bind(saver);
      let puts = 0;
      saver.put = async (...given) => {
        if (++puts === cut) throw new Error("connection lost");
        return put(...given);
      };
      const { go } = run(saver);
      const script = [plan, [read, save], done, report];
      const broken = scripted(...script);
      await expect(go(broken)).rejects.toThrow("connection lost");

      const made = broken.doGenerateCalls.length;
      const model = scripted(...script.slice(made), new Error("called again"));
      const result = await go(model, { resume: true });
      expect(result.report).toBe("Finance checks first.");
      expect(result.findings).toEqual([saved]);
      expect(result.usage.modelCalls).toBe(4);
      expect(made + model.doGenerateCalls.length).toBe(4);
    },
  );

  it("continues a run killed as it started, with only its question saved", async () => {
    const saver = new MemorySaver();
    const { put, putWrites } = saver;
    let puts = 0;
    saver.put = (...given) => {
      if (++puts > 1) throw new Error("killed");
      return put.apply(saver, given);
    };
    saver.putWrites = () => {
      throw new Error("killed");
    };
    const { go, state } = run(saver);
    await expect(go(scripted(plan))).rejects.toThrow("killed");
    expect(await state()).not.toHaveProperty("topic");
    Object.assign(saver, { put, putWrites });

    const model = scripted(plan, [read, save], done, report);
    await expect(go(model, { resume: true, topic: "theft" })).rejects.toThrow(
      'The run "one" is on the topic vendor, not theft.',
    );
    const result = await go(model, { resume: true });
    expect(result.report).toBe("Finance checks first.");
    expect(result.usage.modelCalls).toBe(4);
  });

  it("gives a finished run's result without calling the model", async () => {
    const { go } = run();
    const first = await go(scripted(plan, [read, save], done, report));
    const model = scripted(new Error("called"));
    expect(await go(model, { resume: true })).toEqual(first);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("refuses to resume on another topic, or a run that doesn't exist", async () => {
    const { go } = run();
    await go(scripted(plan, [read, save], done, report));
    const model = scripted(new Error("called"));
    await expect(go(model, { resume: true, topic: "theft" })).rejects.toThrow(
      'The run "one" is on the topic vendor, not theft.',
    );
    await expect(go(model, { resume: true, thread: "two" })).rejects.toThrow(
      'There is no saved run "two".',
    );
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("saves every model call in traces", async () => {
    await query("delete from traces");
    const model = traced(scripted(plan, [read, save], done, report));
    await withTrace({ tenant: "terminal" }, () =>
      researchOnLangGraph({
        topic: "vendor",
        thread: "traced",
        model,
        saver: new MemorySaver(),
      }),
    );
    const rows = await query("select tenant, name, prompt from traces");
    expect(rows).toEqual(
      Array(4).fill({
        tenant: "terminal",
        name: "research-langgraph",
        prompt: "workbot/research-langgraph@1",
      }),
    );
  });
});
