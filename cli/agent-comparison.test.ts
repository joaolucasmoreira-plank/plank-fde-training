import { MockLanguageModelV4 } from "ai/test";
import { expect, it } from "vitest";

import type { Golden } from "../src/lib/eval.ts";
import { compareAgents, decide, type Result } from "./agent-comparison.ts";

const result = (name: string, mean: number, dollars: number): Result => ({
  name,
  mean,
  sd: 0.2,
  dollars,
  seconds: 1,
});

// At a spread of 0.2 over 17 cases, up to 0.13 is noise.
it("picks the cheapest design within noise of the best", () => {
  const { winner, cheaper } = decide(
    [result("team", 0.95, 0.02), result("one", 0.85, 0.002)],
    17,
  );
  expect(winner.name).toBe("one");
  expect(cheaper).toEqual([]);
});

it("picks a better score beyond noise, and names the cheaper design it beat", () => {
  const { winner, cheaper } = decide(
    [result("team", 0.95, 0.02), result("one", 0.75, 0.002)],
    17,
  );
  expect(winner.name).toBe("team");
  expect(cheaper.map(({ name }) => name)).toEqual(["one"]);
});

it("has nothing for a person to weigh when the better design is the cheapest", () => {
  const { winner, cheaper } = decide(
    [result("team", 0.7, 0.02), result("one", 0.95, 0.002)],
    17,
  );
  expect(winner.name).toBe("one");
  expect(cheaper).toEqual([]);
});

const golden = (id: string): Golden => ({
  id,
  kind: "answer",
  question: "How long?",
  criteria: "Says 30 days.",
  mustNotContain: ["90 days"],
  source: "golden",
});

const judgeModel = () =>
  new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [
        { type: "text", text: JSON.stringify({ score: 0.8, reason: "Fine." }) },
      ],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: {
          total: 1,
          noCache: 1,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
      warnings: [],
    }),
  });

it("scores each design's report, and one without a report 0 with no judge", async () => {
  const model = judgeModel();
  const lines: string[] = [];
  const results = await compareAgents({
    cases: [golden("deadline")],
    designs: [
      {
        name: "team",
        investigate: async () => ({
          text: "30 days.",
          report: "30 days.",
          dollars: 0.02,
        }),
      },
      {
        name: "one",
        investigate: async () => ({ text: "30 days.", dollars: 0.01 }),
      },
    ],
    judgeModel: model,
    check: async () => {},
    print: (line) => lines.push(line),
  });

  expect(results.map(({ mean, dollars }) => [mean, dollars])).toEqual([
    [0.8, 0.02],
    [0, 0.01],
  ]);
  expect(model.doGenerateCalls).toHaveLength(1);
  expect(lines[2]).toBe(
    "| deadline | 0.80, $0.0200, 0 s | 0.00, $0.0100, 0 s |",
  );
});

it("starts no more cases once the check fails", async () => {
  let checks = 0;
  const asked: string[] = [];
  const cases = ["a", "b", "c", "d", "e"].map(golden);
  await expect(
    compareAgents({
      cases,
      designs: [
        {
          name: "one",
          investigate: async (question) => {
            asked.push(question);
            return { text: "", dollars: 0 };
          },
        },
      ],
      judgeModel: judgeModel(),
      check: async () => {
        if (++checks > 1) throw new Error("Spent.");
      },
      print: () => {},
    }),
  ).rejects.toThrow("Spent.");
  expect(asked).toHaveLength(4);
});
