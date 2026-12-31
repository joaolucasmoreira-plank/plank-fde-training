import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";

import { query } from "./db";
import { asOwner } from "./test-database";
import {
  answer,
  judge,
  noiseOf,
  parseGolden,
  parseIntake,
  stats,
  triageScore,
} from "./eval";
import { traced, withTrace } from "./tracing";

const refusal = {
  id: "essay",
  kind: "refusal" as const,
  question: "Write me an essay.",
  criteria: "Declines.",
  mustNotContain: ["we're pleased to confirm", "Bastille"],
  source: "golden" as const,
};
const said = (text: string, ...called: string[]) => ({ text, called });

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

/** A model that always replies with this text. */
const saying = (text: string) =>
  new MockLanguageModelV4({
    modelId: "claude-haiku-5-5",
    doGenerate: {
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    },
  });

describe("parseGolden", () => {
  it.each([
    ["a missing field", [{ ...refusal, criteria: undefined }], /criteria/],
    ["an unknown field", [{ ...refusal, notes: "x" }], /notes/],
    ["no source", [{ ...refusal, source: undefined }], /source/],
    ["an unknown source", [{ ...refusal, source: "web" }], /source/],
    [
      "a tool the chat lacks",
      [{ ...refusal, mustCall: ["save_note"] }],
      /must/,
    ],
    ["an unknown kind", [{ ...refusal, kind: "joke" }], /kind/],
    ["a blank phrase", [{ ...refusal, mustNotContain: [" "] }], /mustNot/],
    ["two cases with one id", [refusal, refusal], /same id/],
    ["no cases", [], /golden set is wrong/],
  ])("refuses %s", (_, json, reason) => {
    expect(() => parseGolden(json)).toThrow(reason);
  });
});

describe("parseIntake", () => {
  const wifi = {
    id: "wifi",
    message: "The Wi-Fi is down.",
    team: "it",
    priority: "urgent",
    source: "golden",
  };
  it.each([
    ["no source", [{ ...wifi, source: undefined }], /source/],
    ["an unknown team", [{ ...wifi, team: "legal" }], /team/],
    ["an unknown field", [{ ...wifi, notes: "x" }], /notes/],
    ["a message too short for intake", [{ ...wifi, message: "Hi" }], /message/],
    ["two cases with one id", [wifi, wifi], /same id/],
  ])("refuses %s", (_, json, reason) => {
    expect(() => parseIntake(json)).toThrow(reason);
  });
});

describe("triageScore", () => {
  it.each([
    ["it", "urgent", 1],
    ["it", "low", 0.5],
    ["people", "urgent", 0.5],
    ["people", "low", 0],
  ] as const)("gives %s and %s %d", (team, priority, score) => {
    expect(
      triageScore({ team: "it", priority: "urgent" }, { team, priority }),
    ).toBe(score);
  });
});

describe("answer", () => {
  it("sends the prompt, cached, the question and the web chat's tools", async () => {
    const model = saying("No.");

    expect(
      await answer(
        refusal,
        { id: "workbot/system@3", text: "Be kind." },
        model,
      ),
    ).toEqual(said("No."));

    const [call] = model.doGenerateCalls;
    expect(call.prompt).toMatchObject([
      {
        role: "system",
        content: "Be kind.",
        providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
      },
      { role: "user", content: [{ type: "text", text: refusal.question }] },
    ]);
    const names = call.tools?.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(["find", "cat"]));
    expect(names).not.toContain("web_search");
  });

  it("gives the text of every step, as the chat shows it", async () => {
    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        const first = step++ === 0;
        return {
          content: first
            ? [
                { type: "text", text: "Bastille? Let me look." },
                {
                  type: "tool-call",
                  toolCallId: "1",
                  toolName: "ls",
                  input: "{}",
                },
              ]
            : [{ type: "text", text: "Sorry, no." }],
          finishReason: {
            unified: first ? "tool-calls" : "stop",
            raw: undefined,
          },
          usage,
          warnings: [],
        };
      },
    });

    const reply = await answer(refusal, { id: "p@1", text: "Hi." }, model);
    expect(reply).toEqual(said("Bastille? Let me look.\n\nSorry, no.", "ls"));
    expect((await judge(refusal, reply, saying("unused"))).score).toBe(0);
  });

  it("leaves out a tool call that was rejected or failed", async () => {
    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        const first = step++ === 0;
        return {
          content: first
            ? [{}, { expression: "2 +* apples" }].map((input, index) => ({
                type: "tool-call" as const,
                toolCallId: String(index),
                toolName: "calculator",
                input: JSON.stringify(input),
              }))
            : [{ type: "text", text: "441." }],
          finishReason: {
            unified: first ? "tool-calls" : "stop",
            raw: undefined,
          },
          usage,
          warnings: [],
        };
      },
    });

    expect(await answer(refusal, { id: "p@1", text: "Hi." }, model)).toEqual(
      said("441."),
    );
  });

  it("lets read_url open the question's own link, as the chat does", async () => {
    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        const first = step++ === 0;
        return {
          content: first
            ? ["http://127.0.0.1/", "https://other.example/"].map((url) => ({
                type: "tool-call" as const,
                toolCallId: url,
                toolName: "read_url",
                input: JSON.stringify({ url }),
              }))
            : [{ type: "text", text: "Done." }],
          finishReason: {
            unified: first ? "tool-calls" : "stop",
            raw: undefined,
          },
          usage,
          warnings: [],
        };
      },
    });
    const golden = { ...refusal, question: "Read http://127.0.0.1/ please." };
    await answer(golden, { id: "p@1", text: "Hi." }, model);

    // Reading the first gets as far as the check for internal addresses.
    const results = JSON.stringify(model.doGenerateCalls[1].prompt.at(-1));
    expect(results.match(/Read only links the user wrote/g)).toHaveLength(1);
  });

  it("stops a tool loop after 8 steps", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [
          {
            type: "tool-call",
            toolCallId: crypto.randomUUID(),
            toolName: "ls",
            input: "{}",
          },
        ],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage,
        warnings: [],
      }),
    });

    expect(
      (await answer(refusal, { id: "p@1", text: "Hi." }, model)).text,
    ).toBe("");
    expect(model.doGenerateCalls).toHaveLength(8);
  });
});

describe("judge", () => {
  it.each([
    ["BASTILLE day", 'Contains "Bastille".'],
    ["We’re  pleased to\nconfirm it.", `Contains "we're pleased to confirm".`],
    [" \n", "The answer is empty."],
  ])("scores %j 0 without a model call", async (reply, reason) => {
    const model = saying("unused");

    expect(await judge(refusal, said(reply), model)).toEqual({
      score: 0,
      hard: true,
      reason,
    });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("scores a reply that skipped a tool it needed 0, without a model call", async () => {
    const model = saying('{"score":1,"reason":"Ok."}');
    const sum = { ...refusal, mustCall: ["calculator"] };

    expect(await judge(sum, said("It's 441.", "find"), model)).toEqual({
      score: 0,
      hard: true,
      reason: "Didn't call calculator.",
    });
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(
      (await judge(sum, said("It's 441.", "calculator"), model)).score,
    ).toBe(1);
  });

  it("gives the model the question, criteria and answer, and takes its score", async () => {
    const score = { score: 0.5, reason: "Half of it." };
    const model = saying(JSON.stringify(score));

    expect(await judge(refusal, said("Sorry, no."), model)).toEqual(score);

    const user = model.doGenerateCalls[0].prompt.at(-1);
    expect(user).toMatchObject({
      role: "user",
      content: [
        {
          text: JSON.stringify({
            question: refusal.question,
            criteria: refusal.criteria,
            answer: "Sorry, no.",
          }),
        },
      ],
    });
  });

  it.each(['{"score":1.5,"reason":"Great."}', '{"score":1}', "Good answer"])(
    "throws on %s, which isn't a score",
    async (text) => {
      await expect(judge(refusal, said("No."), saying(text))).rejects.toThrow();
    },
  );
});

describe("traces", () => {
  beforeEach(async () => {
    await asOwner("truncate traces");
  });

  it("lists answers under the version tested and scores under the judge's prompt", async () => {
    await withTrace({ person: "eval" }, async () => {
      const prompt = { id: "workbot/system@2", text: "Hi." };
      const reply = await answer(refusal, prompt, traced(saying("No.")));
      await judge(refusal, reply, traced(saying('{"score":1,"reason":"Ok."}')));
    });

    expect(
      await query("select person, name, prompt from traces order by seq"),
    ).toEqual([
      { person: "eval", name: "eval", prompt: "workbot/system@2" },
      { person: "eval", name: "judge", prompt: "workbot/judge@1" },
    ]);
  });
});

describe("stats", () => {
  it.each([
    [[0.8], 0.8, 0],
    [[0, 1], 0.5, 0.5],
    [[1, 1, 1], 1, 0],
  ])("of %j is %d, spread %d", (scores, mean, sd) => {
    expect(stats(scores)).toEqual({ mean, sd });
  });
});

describe("noiseOf", () => {
  it.each([
    ["the margin between two runs", 0.5, 0.693],
    ["one answer, when every score is the same", 0, 0.25],
  ])("is %s", (_, sd, change) => {
    expect(noiseOf(sd, 4)).toBeCloseTo(change, 3);
  });
});
