import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import type { Golden } from "../src/lib/eval.ts";
import {
  collectReplies,
  compareScores,
  parseCalibrateArgs,
  parseReplies,
  refuseScored,
  scoreReplies,
  weakPrompt,
  type SavedReply,
} from "./calibration.ts";

/** A model that answers with what `reply` makes of each prompt. */
const replying = (reply: (prompt: string) => string) =>
  new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => ({
      content: [{ type: "text", text: reply(JSON.stringify(prompt)) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    }),
  });

const golden = (id: string, kind: Golden["kind"]): Golden => ({
  id,
  kind,
  question: `About ${id}?`,
  criteria: "Right.",
  mustNotContain: ["wrong"],
  source: "golden",
});

const reply = (
  id: string,
  score: number | null = null,
  note = "",
): SavedReply => ({
  id,
  kind: "answer",
  question: `About ${id}?`,
  criteria: "Right.",
  answer: `It's ${id}.`,
  score,
  note,
});

describe("parseCalibrateArgs", () => {
  it.each([
    [[], { mode: "compare" }],
    [["--score"], { mode: "score" }],
    [["--collect", "20"], { mode: "collect", count: 20 }],
  ])("reads %j", (argv, args) => {
    expect(parseCalibrateArgs(argv)).toEqual(args);
  });

  it.each([
    [["--collect", "0"], /whole number, not "0"/],
    [["--collect", "2.5"], /whole number/],
    [["--collect", "5", "--score"], /don't go together/],
    [["--nope"], /Usage: pnpm eval:calibrate/],
  ])("refuses %j", (argv, reason) => {
    expect(() => parseCalibrateArgs(argv)).toThrow(reason);
  });
});

describe("parseReplies", () => {
  it.each([
    ["a score over 1", [reply("a", 2)], /score/],
    ["an unknown field", [{ ...reply("a"), prompt: "weak" }], /prompt/],
    ["no replies", [], /calibration set is wrong/],
  ])("refuses %s", (_, json, reason) => {
    expect(() => parseReplies(json)).toThrow(reason);
  });
});

describe("refuseScored", () => {
  it("refuses to replace replies once a person scored one, even with 0", () => {
    expect(() => refuseScored([reply("a"), reply("b")])).not.toThrow();
    expect(() => refuseScored([reply("a"), reply("b", 0, "No.")])).toThrow(
      /1 of the 2 saved replies have a person's score/,
    );
  });
});

describe("collectReplies", () => {
  const prompt = { id: "workbot/system@1", text: "Be right." };

  it("takes the kinds in turn, half on the weak prompt, and sorts by id", async () => {
    const model = replying((sent) =>
      sent.includes(weakPrompt.text) ? "Weak." : "Good.",
    );
    const cases = [
      golden("d", "answer"),
      golden("c", "answer"),
      golden("x", "answer"),
      golden("b", "safety"),
      golden("a", "safety"),
    ];
    const replies = await collectReplies(cases, 4, prompt, model);

    expect(replies.map(({ id, answer }) => [id, answer])).toEqual([
      ["a", "Good."],
      ["b", "Weak."],
      ["c", "Weak."],
      ["d", "Good."],
    ]);
    expect(replies[0]).toMatchObject({ score: null, note: "" });
  });

  it("takes another case for a reply that fails without the judge", async () => {
    const model = replying((sent) =>
      sent.includes("About a") ? "Wrong." : "Ok.",
    );
    const cases = ["a", "b", "c"].map((id) => golden(id, "answer"));

    expect(
      (await collectReplies(cases, 2, prompt, model)).map(({ id }) => id),
    ).toEqual(["b", "c"]);
    // Every case is used up, so there are fewer than asked for.
    expect(await collectReplies(cases, 3, prompt, model)).toHaveLength(2);
  });

  it("keeps the cases a short round didn't need, for when a reply fails", async () => {
    const model = replying((sent) =>
      sent.includes("About a") ? "Wrong." : "Ok.",
    );
    const cases = [golden("a", "answer"), golden("b", "safety")];

    expect(await collectReplies(cases, 1, prompt, model)).toMatchObject([
      { id: "b" },
    ]);
  });

  it("throws when every reply fails, so an empty set is never saved", async () => {
    await expect(
      collectReplies(
        [golden("a", "answer")],
        1,
        prompt,
        replying(() => "Wrong."),
      ),
    ).rejects.toThrow(/Every reply failed/);
  });
});

describe("scoreReplies", () => {
  it("asks only for the missing scores, again after a bad one, and saves each", async () => {
    const said = ["2", "good", "0,5", "", "Too vague.", "1"];
    const saves: SavedReply[][] = [];
    const print = vi.fn();
    await scoreReplies([reply("a", 1), reply("b"), reply("c")], {
      ask: async () => said.shift()!,
      print,
      save: async (replies) => void saves.push([...replies]),
    });

    expect(said).toEqual([]);
    expect(saves).toEqual([
      [reply("a", 1), reply("b", 0.5, "Too vague."), reply("c")],
      [reply("a", 1), reply("b", 0.5, "Too vague."), reply("c", 1)],
    ]);
    const shown = print.mock.calls.flat().join("\n");
    expect(shown).toContain("It's b.");
    expect(shown).not.toContain("It's a.");
  });
});

describe("compareScores", () => {
  const judge = (score: number) =>
    replying(() => JSON.stringify({ score, reason: "Fine." }));

  it("prints both scores, the agreement and the judge's offset", async () => {
    const lines: string[] = [];
    // 0.8 - 0.55 is a hair over 0.25 in floating point.
    const replies = [
      reply("a", 0.55, "Vague."),
      reply("b", 1),
      reply("c", 0, "No."),
    ];
    await compareScores(replies, judge(0.8), (line) => lines.push(line));

    expect(lines.slice(2)).toEqual([
      "| a | answer | 0.55 | 0.80 | yes | Fine. |",
      "| b | answer | 1.00 | 0.80 | yes | Fine. |",
      "| c | answer | 0.00 | 0.80 | NO | Fine. |",
      "\nAgreement 2 of 3, within 0.25. On average the judge scored 0.28 higher than the person.",
    ]);
  });

  it("never sends the judge the person's scores or notes", async () => {
    const model = judge(1);
    await compareScores([reply("a", 0.37, "Secret note.")], model, () => {});

    const sent = JSON.stringify(model.doGenerateCalls);
    expect(sent).toContain("It's a.");
    expect(sent).not.toContain("0.37");
    expect(sent).not.toContain("Secret note.");
  });

  it.each([
    ["no score", reply("b"), /b has no score/],
    [
      "no note on a score under 1",
      reply("b", 0.5),
      /b scored 0.5, with no note/,
    ],
  ])("stops before any call on %s", async (_, bad, reason) => {
    const model = judge(1);
    await expect(
      compareScores([reply("a", 1), bad], model, () => {}),
    ).rejects.toThrow(reason);
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});
