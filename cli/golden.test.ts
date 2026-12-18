import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";

import { query } from "../src/lib/db.ts";
import { addVersion, versions } from "../src/lib/prompts.ts";
import { systemName, systemPrompt } from "../src/lib/system-prompt.ts";
import { findPrompt, parseEvalArgs, runEval } from "./golden.ts";

describe("parseEvalArgs", () => {
  it("tests the code's prompt twice on every kind by default", () => {
    expect(parseEvalArgs([])).toEqual({
      prompt: "workbot/system@code",
      runs: 2,
      only: undefined,
    });
  });

  it("reads each flag", () => {
    expect(
      parseEvalArgs([
        "--prompt",
        "workbot/system@2",
        "--runs=10",
        "--only",
        "refusal",
      ]),
    ).toEqual({ prompt: "workbot/system@2", runs: 10, only: "refusal" });
  });

  it.each([
    [["--runs", "0"], /from 1 to 10, not "0"/],
    [["--runs", "11"], /from 1 to 10/],
    [["--runs", "1.5"], /whole number/],
    [["--runs="], /whole number/],
    [["--only", "joke"], /answer, escalation, refusal, not "joke"/],
    [["--only="], /not ""/],
    [["--fast"], /--fast/],
    [["extra"], /extra/],
  ])("refuses %j with the usage", (argv, reason) => {
    expect(() => parseEvalArgs(argv)).toThrow(reason);
    expect(() => parseEvalArgs(argv)).toThrow(/Usage: pnpm eval/);
  });
});

describe("findPrompt", () => {
  beforeEach(async () => {
    await query("truncate prompts");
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
  const golden = (id: string) => ({
    id,
    kind: "answer" as const,
    question: `About ${id}?`,
    criteria: "Right.",
    mustNotContain: ["wrong"],
  });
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
  const prompt = { id: "workbot/system@1", text: "Hi." };

  it("prints a row per case, then the mean and spread of every score", async () => {
    const lines: string[] = [];
    await runEval({
      cases: [golden("one"), golden("two")],
      prompt,
      runs: 2,
      model: model(["Yes.", "Yes.", "Wrong.", "Wrong."]),
      judgeModel: model([
        '{"score":1,"reason":"Good."}',
        `{"score":1,"reason":"a|b ${"x".repeat(300)}"}`,
      ]),
      print: (line) => lines.push(line),
    });

    expect(lines[0]).toBe("Prompt workbot/system@1, 2 cases, 2 runs each\n");
    expect(lines[3]).toMatch(
      /^\| one \| answer \| 1\.00 \| 0\.00 \| a\\\|b x+… \|$/,
    );
    expect(lines[4]).toBe('| two | answer | 0.00 | 0.00 | Contains "wrong". |');
    expect(lines[5]).toBe("\nMean 0.50, SD 0.50 over 4 scored answers");
  });

  it("stops when a model call fails, with no row for the case and no mean", async () => {
    const lines: string[] = [];
    await expect(
      runEval({
        cases: [golden("one")],
        prompt,
        runs: 1,
        model: model([]),
        judgeModel: model([]),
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

    await expect(
      runEval({
        cases: [golden("one"), golden("two")],
        prompt,
        runs: 1,
        model: model(["Yes."]),
        judgeModel,
        print: () => {},
      }),
    ).rejects.toThrow("The model is down.");
    expect(finished).toBe(true);
  });
});
