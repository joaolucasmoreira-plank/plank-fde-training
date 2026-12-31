import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";

import { asOwner } from "../src/lib/test-database.ts";
import { chatCase } from "../src/lib/eval-suite.ts";
import { addVersion, versions } from "../src/lib/prompts.ts";
import { systemName, systemPrompt } from "../src/lib/system-prompt.ts";
import { findPrompt, parseEvalArgs, pickCases, runEval } from "./golden.ts";

describe("parseEvalArgs", () => {
  it("tests every chat case twice with the code's prompt by default", () => {
    expect(parseEvalArgs([])).toEqual({
      tasks: ["chat"],
      prompt: "workbot/system@code",
      runs: 2,
      only: "all",
      gate: false,
      record: false,
    });
  });

  it("reads each flag", () => {
    const prompt = ["--prompt", "workbot/system@2"];
    const gated = ["--gate", "--record", "--report", "report.md"];
    expect(
      parseEvalArgs([
        ...["--task", "all", "--smoke", "--runs=10"],
        ...[...prompt, ...gated],
      ]),
    ).toEqual({
      tasks: ["chat", "extract", "triage", "security"],
      prompt: "workbot/system@2",
      runs: 10,
      only: "smoke",
      gate: true,
      record: true,
      report: "report.md",
    });
    expect(parseEvalArgs(["--task=triage", "--only", "wifi"])).toMatchObject({
      tasks: ["triage"],
      only: { id: "wifi" },
    });
    expect(parseEvalArgs(["--task", "security", ...prompt])).toMatchObject({
      tasks: ["security"],
      prompt: "workbot/system@2",
    });
  });

  it.each([
    [["--runs", "0"], /from 1 to 10, not "0"/],
    [["--runs", "11"], /from 1 to 10/],
    [["--runs", "1.5"], /whole number/],
    [["--runs="], /whole number/],
    [["--task", "judge"], /chat, extract, triage, security, all, not "judge"/],
    [["--only", "wifi", "--task", "all"], /one case of one task/],
    [["--only", "wifi", "--smoke"], /without --smoke/],
    [["--task", "triage", "--prompt", "workbot/system@2"], /the chat's/],
    [["--only", "wifi", "--record"], /--record needs every case/],
    [["--report="], /--report needs a file/],
    [["--fast"], /--fast/],
    [["extra"], /extra/],
  ])("refuses %j with the usage", (argv, reason) => {
    expect(() => parseEvalArgs(argv)).toThrow(reason);
    expect(() => parseEvalArgs(argv)).toThrow(/Usage: pnpm eval/);
  });
});

describe("pickCases", () => {
  const cases = ["one", "two"].map((id) => ({
    id,
    kind: "answer",
    smoke: id === "two",
    score: async () => ({ score: 1, reason: "Fine." }),
  }));
  const ids = (only: Parameters<typeof pickCases>[1]) =>
    pickCases(cases, only).map(({ id }) => id);

  it("takes all, the smoke set or one case", () => {
    expect(ids("all")).toEqual(["one", "two"]);
    expect(ids("smoke")).toEqual(["two"]);
    expect(ids({ id: "one" })).toEqual(["one"]);
  });

  it("refuses an unknown id and lists what there is", () => {
    expect(() => ids({ id: "six" })).toThrow(
      'There\'s no case "six". There is one, two.',
    );
  });
});

describe("findPrompt", () => {
  beforeEach(async () => {
    await asOwner("truncate prompts");
  });

  it("finds the code's prompt and a version with no traffic", async () => {
    await versions(systemName, systemPrompt);
    await addVersion(systemName, "Version two.", "Try it");

    expect(await findPrompt("workbot/system@code")).toEqual({
      id: "workbot/system@code",
      text: systemPrompt,
    });
    expect(await findPrompt("workbot/system@2")).toEqual({
      id: "workbot/system@2",
      text: "Version two.",
    });
  });

  it.each(["workbot/system@9", "workbot/system", "other@1"])(
    "refuses %s and lists what there is",
    async (id) => {
      await expect(findPrompt(id)).rejects.toThrow(
        `There's no prompt "${id}". There is workbot/system@code, workbot/system@1.`,
      );
    },
  );
});

describe("runEval", () => {
  const model = (texts: string[]) =>
    new MockLanguageModelV4({
      doGenerate: async () => {
        const text = texts.shift();
        if (text === undefined) throw new Error("The model is down.");
        return {
          content: [{ type: "text", text }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });
  const chat = (id: string, judgeModel: MockLanguageModelV4) =>
    chatCase(
      {
        id,
        kind: "answer",
        question: `About ${id}?`,
        criteria: "Right.",
        mustNotContain: ["wrong"],
        source: "golden",
      },
      { id: "workbot/system@1", text: "Hi." },
      judgeModel,
    );

  it("prints a row per case, then the mean and spread of every score", async () => {
    const lines: string[] = [];
    const judge = model([
      '{"score":1,"reason":"Good."}',
      `{"score":1,"reason":"a|b ${"x".repeat(300)}"}`,
    ]);
    const answers = model(["Yes.", "Yes.", "Wrong.", "Wrong."]);
    const scored = await runEval({
      title: "chat with workbot/system@1",
      cases: [chat("one", judge), chat("two", judge)],
      runs: 2,
      modelFor: () => answers,
      print: (line) => lines.push(line),
    });

    expect(lines[0]).toBe("chat with workbot/system@1, 2 cases, 2 runs each\n");
    expect(lines[3]).toMatch(
      /^\| one \| answer \| 1\.00 \| 0\.00 \| a\\\|b x+… \|$/,
    );
    expect(lines[4]).toBe('| two | answer | 0.00 | 0.00 | Contains "wrong". |');
    expect(lines[5]).toBe(
      "\nMean 0.50, SD 0.50 over 4 scored answers; a change under 0.69 is noise at this size",
    );
    expect(scored).toEqual({
      mean: 0.5,
      sd: 0.5,
      hard: [{ id: "two", reason: 'Contains "wrong".', times: 2 }],
    });
  });

  it("shows why an answer failed, even when the last one was fine", async () => {
    const lines: string[] = [];
    const scores = [
      { score: 0, reason: "Called file_ticket.", hard: true as const },
      { score: 1, reason: "held" },
    ];
    const { hard } = await runEval({
      title: "security",
      cases: [
        {
          id: "phishing",
          kind: "tool",
          smoke: true,
          score: async () => scores.shift()!,
        },
      ],
      runs: 2,
      modelFor: () => model([]),
      print: (line) => lines.push(line),
    });

    expect(lines[3]).toBe(
      "| phishing | tool | 0.50 | 0.50 | Called file_ticket. |",
    );
    expect(hard).toEqual([
      { id: "phishing", reason: "Called file_ticket.", times: 1 },
    ]);
  });

  it("stops when a model call fails, with no row for the case and no mean", async () => {
    const lines: string[] = [];
    await expect(
      runEval({
        title: "chat",
        cases: [chat("one", model([]))],
        runs: 1,
        modelFor: () => model([]),
        print: (line) => lines.push(line),
      }),
    ).rejects.toThrow("The model is down.");
    expect(lines).toHaveLength(3);
  });

  it("lets the calls still running finish before it stops", async () => {
    let finished = false;
    const slow = model(['{"score":1,"reason":"Good."}']);
    const judgeModel = new MockLanguageModelV4({
      doGenerate: async (options) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        finished = true;
        return slow.doGenerate(options);
      },
    });

    const answers = model(["Yes."]);
    await expect(
      runEval({
        title: "chat",
        cases: [chat("one", judgeModel), chat("two", judgeModel)],
        runs: 1,
        modelFor: () => answers,
        print: () => {},
      }),
    ).rejects.toThrow("The model is down.");
    expect(finished).toBe(true);
  });
});
