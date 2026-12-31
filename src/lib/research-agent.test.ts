import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { getDocument, indexKnowledge } from "./knowledge.ts";
import {
  dollarsOf,
  maxModelCalls,
  newNotebook,
  researchModel,
  researchPrompt,
  researchQuestions,
  researchResult,
  researchTools,
  terminal,
  type CallUsage,
} from "./research-agent.ts";
import { runTool } from "./tool.ts";

beforeAll(() => indexKnowledge().then(() => undefined));

afterEach(() => {
  vi.unstubAllGlobals();
});

/** One run: its notebook, and its tools called as a framework would. */
function run() {
  const notebook = newNotebook();
  const tools = researchTools(notebook);
  const call = (name: string, input: unknown) =>
    runTool(tools, name, input, terminal);
  return { notebook, tools, call };
}

const refunds = "knowledge://policies/customer-refunds";
const refundsTitle = getDocument("policies/customer-refunds")!.title;

const usage = (given: Partial<CallUsage>): CallUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...given,
});

it("reads nothing for a call that names no level", async () => {
  const { tools } = run();

  for (const [name, input] of [
    ["search", { query: "refunds" }],
    ["read_url", { url: refunds }],
  ] as const) {
    expect(await runTool(tools, name, input)).toMatchObject({ failed: true });
  }
});

describe("researchTools", () => {
  it("are the 4 the prompt names", () => {
    const names = run().tools.map((tool) => tool.name);
    expect(names).toEqual([
      "search",
      "read_url",
      "save_finding",
      "write_report",
    ]);
    for (const name of names) expect(researchPrompt).toContain(name);
  });

  it("search gives addresses that read_url reads, without the network", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { call } = run();
    const found = await call("search", {
      query: "refunds support agents can approve",
    });
    expect(found.failed).toBe(false);

    const addresses = found.result
      .split("\n")
      .map((line) => line.split(" ")[0]);
    expect(addresses).toContain(refunds);
    expect(new Set(addresses).size).toBe(addresses.length);
    for (const url of addresses) {
      const document = getDocument(url.replace("knowledge://", ""))!;
      expect(await call("read_url", { url })).toMatchObject({
        failed: false,
        result: `# ${document.title}\n\n${document.body.trim()}`,
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("search says when nothing matches", async () => {
    const { result, failed } = await run().call("search", {
      query: "xylophone",
    });
    expect({ result, failed }).toEqual({
      result: "Nothing in the knowledge base matches. Try other words.",
      failed: false,
    });
  });

  it.each([
    "knowledge://policies/no-such-document",
    "knowledge://policies",
    "knowledge://",
    "knowledge://policies/../policies/customer-refunds",
    "policies/customer-refunds",
    "https://example.com/policies/customer-refunds",
    "file:///etc/passwd",
    "",
  ])("read_url refuses %j and says what to do", async (url) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { call, notebook } = run();
    expect(await call("read_url", { url })).toMatchObject({
      failed: true,
      result: `There is no document at "${url}". Use an address that search returned, such as knowledge://section/slug.`,
    });
    expect(notebook.read.size).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keep a finding and a report in their own run's notebook", async () => {
    const one = run();
    const two = run();
    await one.call("read_url", { url: refunds });
    const finding = { claim: "Up to $200 per order.", source: refundsTitle };
    await one.call("save_finding", finding);
    await one.call("write_report", { report: "First." });
    await one.call("write_report", { report: "Second." });

    expect(one.notebook.findings).toEqual([finding]);
    expect(one.notebook.report).toBe("Second.");
    expect(two.notebook).toEqual(newNotebook());
    // What one run read, another can't cite.
    expect((await two.call("save_finding", finding)).failed).toBe(true);
  });

  it("save_finding refuses a source the run didn't read, and names those it did", async () => {
    const { call, notebook } = run();
    const save = (source: string) =>
      call("save_finding", { claim: "Up to $200 per order.", source });
    expect((await save(refundsTitle)).result).toContain(
      "Read so far: none yet.",
    );
    await call("read_url", { url: refunds });
    for (const source of [refunds, "customer-refunds", "Made up", ""]) {
      const { failed, result } = await save(source);
      expect(failed).toBe(true);
      expect(result).toContain(`Read so far: ${refundsTitle}.`);
    }
    expect(notebook.findings).toEqual([]);
  });

  it("write_report fails while no finding is saved", async () => {
    const { call, notebook } = run();
    const { failed, result } = await call("write_report", { report: "Yes." });
    expect(failed).toBe(true);
    expect(result).toMatch(/^Save a finding first/);
    expect(notebook.report).toBeUndefined();
  });

  it("log every call, failed and invalid ones too", async () => {
    const { call, notebook } = run();
    await call("read_url", { url: refunds });
    await call("read_url", { url: "https://example.com" });
    await call("search", { query: "" });
    expect(
      notebook.toolCalls.map(({ name, failed }) => [name, failed]),
    ).toEqual([
      ["read_url", false],
      ["read_url", true],
      ["search", true],
    ]);
  });
});

describe("the prompt", () => {
  it("gives the one limit on model calls", () => {
    expect(maxModelCalls).toBe(12);
    expect(researchPrompt).toContain(`at most ${maxModelCalls} turns`);
    // The closing sentence takes the last call.
    expect(researchPrompt).toContain("write the report by turn 11");
  });
});

describe("researchResult", () => {
  it("holds the notebook, the summed usage, the dollars and the time", async () => {
    const { call, notebook } = run();
    await call("read_url", { url: refunds });
    const finding = { claim: "Up to $200 per order.", source: refundsTitle };
    await call("save_finding", finding);
    await call("write_report", { report: "Up to $200." });
    const calls = [
      usage({ inputTokens: 5_000, outputTokens: 100, cacheWriteTokens: 4_000 }),
      usage({ inputTokens: 6_000, outputTokens: 200, cacheReadTokens: 4_000 }),
    ];
    expect(researchResult(notebook, calls, 1_234)).toEqual({
      report: "Up to $200.",
      findings: [finding],
      toolCalls: notebook.toolCalls,
      usage: {
        modelCalls: 2,
        inputTokens: 11_000,
        outputTokens: 300,
        cacheReadTokens: 4_000,
        cacheWriteTokens: 4_000,
      },
      dollars: dollarsOf(researchModel, calls),
      milliseconds: 1_234,
    });
  });

  it("has no report when the run ended before one", () => {
    const result = researchResult(newNotebook(), [], 10);
    expect(result.report).toBeUndefined();
    expect(result.dollars).toBe(0);
  });
});

describe("dollarsOf", () => {
  it("adds up each call's price, cached tokens included", () => {
    // Haiku: $0.10 in and $0.50 out per million; a cache write is 1.25 times
    // the input price and a read a tenth of it.
    const write = usage({
      inputTokens: 5_000,
      outputTokens: 100,
      cacheWriteTokens: 4_000,
    });
    const read = usage({
      inputTokens: 6_000,
      outputTokens: 200,
      cacheReadTokens: 4_000,
    });
    const dollars =
      (1_000 * 0.1 + 4_000 * 0.125 + 100 * 0.5) / 1e6 +
      (2_000 * 0.1 + 4_000 * 0.01 + 200 * 0.5) / 1e6;
    expect(dollarsOf("claude-haiku-5-5", [write, read])).toBeCloseTo(
      dollars,
      12,
    );
  });

  it("prices each call on its own, so two short prompts don't cost as a long one", () => {
    const short = usage({ inputTokens: 60_000 });
    expect(dollarsOf("claude-haiku-5-5", [short, short])).toBeCloseTo(
      0.012,
      12,
    );
    expect(
      dollarsOf("claude-haiku-5-5", [usage({ inputTokens: 120_000 })]),
    ).toBeCloseTo(0.06, 12);
  });

  it("refuses a model with no listed price", () => {
    expect(() => dollarsOf("made-up-model", [])).toThrow(
      'No price for model "made-up-model" in models.ts.',
    );
  });
});

describe("researchQuestions", () => {
  it("are 5, each answered by documents that exist", () => {
    expect(researchQuestions).toHaveLength(5);
    expect(new Set(researchQuestions.map((q) => q.question)).size).toBe(5);
    expect(new Set(researchQuestions.map((q) => q.topic)).size).toBe(5);
    for (const { documents } of researchQuestions) {
      expect(documents.length).toBeGreaterThan(1);
      for (const path of documents) {
        expect(getDocument(path), path).not.toBeNull();
      }
    }
  });
});
