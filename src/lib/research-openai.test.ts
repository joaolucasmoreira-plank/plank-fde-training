import { InputGuardrailTripwireTriggered } from "@openai/agents";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { query } from "./db.ts";
import { indexKnowledge } from "./knowledge.ts";
import {
  maxModelCalls,
  researchModel,
  researchQuestions,
} from "./research-agent.ts";
import { inRemit, researchOnOpenAI, subjects } from "./research-openai.ts";
import { traced, withTrace } from "./tracing.ts";

// Building the index takes a while when every test file runs at once.
beforeAll(() => indexKnowledge().then(() => undefined), 30_000);
afterEach(() => vi.unstubAllGlobals());

type Generate = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type Part = Generate["content"][number];

let ids = 0;
const call = (toolName: string, input: unknown): Part => ({
  type: "tool-call",
  toolCallId: `call-${++ids}`,
  toolName,
  input: JSON.stringify(input),
});
const thought: Part = {
  type: "reasoning",
  text: "Vendor onboarding covers it.",
  providerMetadata: { anthropic: { signature: "signed" } },
};

/** Answers from a script, one entry a call, repeating the last. */
function scripted(...script: Part[][]) {
  let next = 0;
  return new MockLanguageModelV4({
    modelId: researchModel,
    doGenerate: async () => ({
      content: script[Math.min(next++, script.length - 1)],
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
    }),
  });
}

const question = "What does a new vendor need?";
const finding = { claim: "Finance checks.", source: "Vendor onboarding" };
const research = () => [
  thought,
  call("read_url", { url: "knowledge://policies/vendor-onboarding" }),
  call("save_finding", finding),
];
const handOff = () => [call("transfer_to_Writer", {})];
const write = () => [call("write_report", { report: "Finance checks first." })];
const done: Part[] = [{ type: "text", text: "Done." }];

const toolsOf = (model: MockLanguageModelV4) =>
  model.doGenerateCalls.map(({ tools }) => tools?.map(({ name }) => name));

describe("the remit", () => {
  it("has 20 subjects, and every shared question names one", () => {
    expect(new Set(subjects).size).toBe(20);
    for (const { question } of researchQuestions) {
      expect(inRemit(question), question).toBe(true);
    }
  });

  it.each([
    ["Where is my order?", true],
    ["Who approves INVOICES?", true],
    ["Where is the border?", false],
    ["Who is reordering the shelves?", false],
    ["What is the capital of France?", false],
  ])("%s %s", (asked, expected) => {
    expect(inRemit(asked)).toBe(expected);
  });

  it("throws the guardrail's error on a question outside it, with no model call", async () => {
    const model = scripted(done);
    await expect(
      researchOnOpenAI("What is the capital of France?", model),
    ).rejects.toBeInstanceOf(InputGuardrailTripwireTriggered);
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});

describe("researchOnOpenAI", () => {
  it("has the Researcher hand off to the Writer, who writes the report", async () => {
    const model = scripted(research(), handOff(), write(), done);
    const result = await researchOnOpenAI(question, model);

    expect(result).toMatchObject({
      report: "Finance checks first.",
      findings: [finding],
      usage: {
        modelCalls: 4,
        inputTokens: 4_000,
        outputTokens: 200,
        cacheReadTokens: 1_600,
      },
    });
    expect(result.toolCalls.map(({ name }) => name)).toEqual([
      "read_url",
      "save_finding",
      "write_report",
    ]);
    const researcher = [
      "search",
      "read_url",
      "save_finding",
      "transfer_to_Writer",
    ];
    expect(toolsOf(model)).toEqual([
      researcher,
      researcher,
      ["write_report"],
      ["write_report"],
    ]);
  });

  it("gives the Writer the whole conversation, without the Researcher's thinking", async () => {
    const model = scripted(research(), handOff(), write(), done);
    await researchOnOpenAI(question, model);
    const [, second, third] = model.doGenerateCalls.map(({ prompt }) =>
      JSON.stringify(prompt),
    );
    // Within one agent, the thinking goes back, as the API asks.
    expect(second).toContain('"reasoning"');
    expect(third).not.toContain('"reasoning"');
    expect(third).toContain("Saved finding 1.");
    expect(third).toContain(question);
  });

  it("refuses the Researcher's write_report, an unknown tool and invalid input, and logs each once", async () => {
    const model = scripted(
      [
        ...research(),
        ...write(),
        call("browse", { url: "x" }),
        call("search", { query: 5 }),
      ],
      handOff(),
      done,
    );
    const { report, toolCalls } = await researchOnOpenAI(question, model);

    expect(report).toBeUndefined();
    const failed = toolCalls.filter((call) => call.failed);
    expect(failed.map(({ name }) => name).sort()).toEqual([
      "browse",
      "search",
      "write_report",
    ]);
    const heard = JSON.stringify(model.doGenerateCalls[1].prompt);
    for (const { result } of failed) {
      expect(heard).toContain(JSON.stringify(result).slice(1, -1));
    }
  });

  it("stops at 12 model calls, both agents counted, and still says what it spent", async () => {
    const lookUp = () => [call("search", { query: "vendor" })];
    const model = scripted(
      ...Array.from({ length: 5 }, lookUp),
      handOff(),
      // The Writer has no search, so it never gets anywhere.
      ...Array.from({ length: 10 }, lookUp),
    );
    const result = await researchOnOpenAI(question, model);
    expect(model.doGenerateCalls).toHaveLength(maxModelCalls);
    expect(result.report).toBeUndefined();
    expect(result.usage.modelCalls).toBe(maxModelCalls);
    expect(result.dollars).toBeGreaterThan(0);
  });

  it("saves every model call in traces, and sends nothing to OpenAI", async () => {
    await query("delete from traces");
    vi.stubEnv("OPENAI_API_KEY", "test");
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const model = traced(scripted(research(), handOff(), write(), done));
    await withTrace({ tenant: "terminal" }, () =>
      researchOnOpenAI(question, model),
    );
    const { getGlobalTraceProvider } = await import("@openai/agents");
    await getGlobalTraceProvider().forceFlush();
    vi.unstubAllEnvs();

    expect(fetched).not.toHaveBeenCalled();
    const rows = await query(
      "select tenant, prompt, input, output from traces",
    );
    expect(rows).toEqual(
      Array(4).fill({
        tenant: "terminal",
        prompt: "workbot/research-openai@1",
        input: 1_000,
        output: 50,
      }),
    );
  });
});
