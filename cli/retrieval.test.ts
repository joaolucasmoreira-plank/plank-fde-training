import { MockLanguageModelV4 } from "ai/test";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { EMBEDDING_DIMENSIONS, type Embedder } from "../src/lib/embeddings.ts";
import { indexKnowledge, MAX_RESULTS } from "../src/lib/knowledge.ts";
import {
  compareRetrieval,
  formatPair,
  formatTotals,
  openingLine,
  retrievalQuestions,
  TOP_CHUNKS,
  agentAnswer,
  searchedBy,
  topFiveAnswer,
  type Comparison,
} from "./retrieval.ts";

type Generate = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type Part = Generate["content"][number];
type Call = MockLanguageModelV4["doGenerateCalls"][number];

// Every model call costs 100 tokens in and 20 out.
const usage = {
  inputTokens: {
    total: 100,
    noCache: 100,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};
const callDollars = (100 * 0.1 + 20 * 0.5) / 1_000_000;

function reply(...content: Part[]): Generate {
  return {
    content,
    finishReason: {
      unified: content.some((part) => part.type === "tool-call")
        ? "tool-calls"
        : "stop",
      raw: undefined,
    },
    usage,
    warnings: [],
  };
}

const call = (id: string, toolName: string, input: unknown): Part => ({
  type: "tool-call",
  toolCallId: id,
  toolName,
  input: JSON.stringify(input),
});

// The knowledge specialist's 4 steps: find, cat, save a finding, answer.
const agentSteps = [
  () => call("c1", "find", { query: "refunds" }),
  () => call("c2", "cat", { path: "policies/customer-refunds" }),
  () =>
    call("c3", "save_finding", {
      text: "Agents refund up to $200.",
      source: "customer-refunds",
    }),
  (): Part => ({ type: "text", text: "Agents refund up to $200." }),
];

// The analyst's 2 steps: ask the knowledge specialist, write the report.
const analystSteps = [
  () => call("a1", "ask_knowledge_base", { request: "The refund limit?" }),
  () => call("a2", "write_report", { report: "Up to $200." }),
];

/**
 * A model that answers the single call with text, and runs the analyst
 * through its 2 steps and the knowledge specialist through its 4, each told
 * by its tools, and the step by how many replies the prompt already holds.
 */
function fakeModel(steps = agentSteps) {
  return new MockLanguageModelV4({
    modelId: "claude-haiku-5-5",
    doGenerate: async ({ tools, prompt }) => {
      if (!tools?.length)
        return reply({ type: "text", text: "From the passages: up to $200." });
      const step = prompt.filter(
        (message) => message.role === "assistant",
      ).length;
      const analyst = tools.some(({ name }) => name === "ask_knowledge_base");
      return reply((analyst ? analystSteps : steps)[step]());
    },
  });
}

const isAgent = (call: Call) => (call.tools?.length ?? 0) > 0;

/** The single call's user prompt, as text. */
function promptText(call: Call): string {
  const user = call.prompt.find((message) => message.role === "user");
  if (user?.role !== "user") throw new Error("No user message.");
  return user.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

// Every chunk and question gets the same embedding, so a search by meaning
// returns MAX_RESULTS chunks.
const embedder: Embedder = {
  model: "fake",
  embed: async (texts) =>
    texts.map(() => new Array(EMBEDDING_DIMENSIONS).fill(0.1)),
};

beforeAll(() => indexKnowledge(embedder).then(() => undefined), 30_000);

describe("compareRetrieval", () => {
  it("asks 10 questions and returns 10 pairs in order, with the tokens added up", async () => {
    const model = fakeModel();
    const printed: number[] = [];

    const { pairs, totals } = await compareRetrieval(retrievalQuestions, {
      model,
      embedder,
      onPair: (_, index) => printed.push(index),
    });

    expect(retrievalQuestions).toHaveLength(10);
    expect(pairs.map(({ question }) => question)).toEqual(
      retrievalQuestions.map(({ question }) => question),
    );
    expect(printed).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // 1 call for top-5, and 2 for the analyst and 4 for its knowledge
    // specialist, per question.
    expect(model.doGenerateCalls.filter((c) => !isAgent(c))).toHaveLength(10);
    expect(model.doGenerateCalls.filter(isAgent)).toHaveLength(60);

    for (const { topFive, agent } of pairs) {
      expect(topFive.text).toBe("From the passages: up to $200.");
      expect(topFive.usage).toEqual({
        inputTokens: 100,
        outputTokens: 20,
        dollars: callDollars,
      });
      expect(topFive.searches).toEqual({ vector: 1, words: 0 });
      expect(agent.text).toMatch(/^Up to \$200\./);
      expect(agent.usage.inputTokens).toBe(600);
      expect(agent.usage.outputTokens).toBe(120);
      expect(agent.usage.dollars).toBeCloseTo(6 * callDollars, 12);
      expect(agent.searches).toEqual({ vector: 1, words: 0 });
    }
    expect(totals.topFive).toEqual({
      inputTokens: 1_000,
      outputTokens: 200,
      dollars: expect.closeTo(10 * callDollars, 12),
    });
    expect(totals.agent).toEqual({
      inputTokens: 6_000,
      outputTokens: 1_200,
      dollars: expect.closeTo(60 * callDollars, 12),
    });
  });

  it("runs the analyst with the knowledge specialist only, and the specialist with the knowledge tools and no web", async () => {
    const model = fakeModel();
    await compareRetrieval(retrievalQuestions.slice(0, 1), { model, embedder });

    const names = model.doGenerateCalls
      .filter(isAgent)
      .map(({ tools }) => (tools ?? []).map(({ name }) => name));
    expect(names[0]).toEqual(["ask_knowledge_base", "write_report"]);
    expect(names[1]).toEqual(["find", "ls", "cat", "grep", "save_finding"]);
    for (const tools of names) {
      expect(tools).not.toContain("ask_web");
      expect(tools).not.toContain("web_search");
      expect(tools).not.toContain("read_url");
    }
  });
});

describe("agentAnswer", () => {
  it("counts each find that couldn't embed its question as matching words", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The first question embeds; the second is refused, as by a rate limit.
    let queries = 0;
    const limited: Embedder = {
      model: "fake",
      embed: async (texts, kind) => {
        if (kind === "query" && queries++ > 0) throw new Error("rate limited");
        return embedder.embed(texts, kind);
      },
    };
    const twoFinds = [
      () => call("c0", "find", { query: "refund limits" }),
      ...agentSteps,
    ];

    const { searches } = await agentAnswer(
      "How much can a support agent refund?",
      fakeModel(twoFinds),
      limited,
    );
    expect(searches).toEqual({ vector: 1, words: 1 });
    vi.restoreAllMocks();
  });

  it("counts a find whose search failed after embedding as matching words", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The question embeds, but to a vector the index can't compare, so the
    // database query fails and the search falls back to words.
    const misfit: Embedder = {
      model: "fake",
      embed: async (texts, kind) =>
        kind === "query"
          ? texts.map(() => [0.1, 0.2])
          : embedder.embed(texts, kind),
    };

    const { searches } = await agentAnswer(
      "How much can a support agent refund?",
      fakeModel(),
      misfit,
    );
    expect(searches).toEqual({ vector: 0, words: 1 });
    vi.restoreAllMocks();
  });

  it("counts every find as matching words without an embedder", async () => {
    const { searches } = await agentAnswer(
      "How much can a support agent refund?",
      fakeModel(),
      undefined,
    );
    expect(searches).toEqual({ vector: 0, words: 1 });
  });
});

describe("searchedBy", () => {
  const found = "0.912  faq/faq-refunds#limits  (Refunds: Limits)";

  it("reads a find result as by meaning only with an embedder, hits and no words note", () => {
    expect(searchedBy(found, embedder)).toBe("vector");
    expect(searchedBy(found, undefined)).toBe("words");
    expect(
      searchedBy(
        `${found}\n\n(This search matched words, not meanings.)`,
        embedder,
      ),
    ).toBe("words");
    expect(
      searchedBy(
        "Nothing in the knowledge base matches. Try other words, or call ls to browse it.",
        embedder,
      ),
    ).toBe("words");
  });
});

describe("topFiveAnswer", () => {
  it("gives the single call exactly 5 chunks, each labelled [Title: Heading], when the search finds 10", async () => {
    const model = fakeModel();
    await topFiveAnswer(
      "How much can a support agent refund?",
      model,
      embedder,
    );

    expect(model.doGenerateCalls).toHaveLength(1);
    expect(model.doGenerateCalls[0].tools ?? []).toHaveLength(0);
    const text = promptText(model.doGenerateCalls[0]);
    expect(MAX_RESULTS).toBe(10);
    expect(text.match(/^\[[^\]\n]+: [^\]\n]+\]$/gm)).toHaveLength(TOP_CHUNKS);
    expect(text).toContain("Question: How much can a support agent refund?");
  });

  it("counts a search that couldn't embed the question as matching words", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: Embedder = {
      model: "fake",
      embed: async () => {
        throw new Error("rate limited");
      },
    };
    const { searches } = await topFiveAnswer(
      "How do I connect to the VPN?",
      fakeModel(),
      failing,
    );
    expect(searches).toEqual({ vector: 0, words: 1 });
    vi.restoreAllMocks();
  });
});

describe("the output", () => {
  const answer = (text: string, inputTokens: number) => ({
    text,
    usage: { inputTokens, outputTokens: 100, dollars: inputTokens / 1_000_000 },
    searches: { vector: 0, words: 1 },
  });
  // ANSI styles left out, as a terminal shows them.
  const plain = (text: string) => text.replace(/\x1b\[\d+m/g, "");

  it("opens with what's compared", () => {
    expect(openingLine).toBe(
      "10 questions, each answered from the 5 best chunks in one call and by the agent exploring with find, ls, cat and grep.",
    );
  });

  it("prints a pair's question, both answers in full and both token counts", () => {
    const pair = {
      question: "How long do I have?",
      topFive: answer("30 days.\n\nWith a receipt.", 1_100),
      agent: answer("30 days [faq-expenses].", 11_900),
    };
    expect(plain(formatPair(pair, 7))).toBe(
      [
        "8. How long do I have?",
        "",
        "top-5  30 days.",
        "",
        "       With a receipt.",
        "",
        "agent  30 days [faq-expenses].",
        "",
        "tokens 1,200 / 12,000 (top-5 / agent)",
        "cost   $0.0011 / $0.0119 (top-5 / agent)",
        "search top-5: 0 by meaning, 1 by words; agent: 0 by meaning, 1 by words",
      ].join("\n"),
    );
  });

  it("prints the totals and how many times more the agent spent", () => {
    const totals: Comparison["totals"] = {
      topFive: { inputTokens: 9_000, outputTokens: 1_000, dollars: 0.0014 },
      agent: { inputTokens: 140_000, outputTokens: 10_000, dollars: 0.019 },
    };
    expect(plain(formatTotals(totals))).toBe(
      [
        "Totals",
        "top-5  10,000 tokens (9,000 in, 1,000 out), $0.0014",
        "agent  150,000 tokens (140,000 in, 10,000 out), $0.0190",
        "The agent used 15.0× the tokens of top-5.",
      ].join("\n"),
    );
  });
});
