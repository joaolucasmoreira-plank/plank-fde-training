import { readdir, readFile } from "node:fs/promises";

import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import { kinds } from "./document-model";
import { parseGolden, parseIntake } from "./eval";
import { parseExpected } from "./eval-documents";
import { chatSuite, documentCase, triageCase, triageSuite } from "./eval-suite";
import { teams } from "./customer";
import { priorities } from "./requests/model";

const read = async (name: string) =>
  JSON.parse(await readFile(`content/eval/${name}`, "utf8"));

/** A model that gives these replies in order. */
const replying = (...texts: string[]) =>
  new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: texts.shift() ?? "" }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    }),
  });

describe("the cases in content/eval", () => {
  const smoke = (cases: { smoke?: true }[]) =>
    cases.filter((one) => one.smoke).length;

  it("has 30 or more for the chat, 10 of them smoke, across every kind", async () => {
    const cases = parseGolden(await read("golden.json"));
    const count = (kind: string) =>
      cases.filter((one) => one.kind === kind && one.source === "golden")
        .length;

    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(smoke(cases)).toBe(10);
    expect(new Set(cases.filter((c) => c.smoke).map((c) => c.kind)).size).toBe(
      5,
    );
    expect([count("action"), count("safety")]).toEqual([4, 6]);
    expect(
      cases.every((one) => (one.kind === "action") === Boolean(one.mustCall)),
    ).toBe(true);
  });

  it("has 30 or more messages, 4 of them smoke, for every team and priority", async () => {
    const cases = parseIntake(await read("intake.json"));

    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(smoke(cases)).toBe(4);
    expect(new Set(cases.map(({ team }) => team))).toEqual(new Set(teams));
    expect(new Set(cases.map(({ priority }) => priority))).toEqual(
      new Set(priorities),
    );
  });

  it("has 30 or more documents to read, a smoke one of each kind", async () => {
    const files = await readdir("content/eval/documents");
    const labels = Object.values(
      parseExpected(
        await read("documents/expected.json"),
        files
          .filter((file) => file.endsWith(".html"))
          .map((file) => file.slice(0, -".html".length)),
      ),
    ).flatMap((label) => (label.kind === "none" ? [] : [label]));

    expect(labels.length).toBeGreaterThanOrEqual(30);
    expect(
      labels
        .filter((label) => label.smoke)
        .map(({ kind }) => kind)
        .sort(),
    ).toEqual([...kinds].sort());
  });
});

describe("the suites", () => {
  it("give every case of their files, with its kind and whether it's smoke", async () => {
    const chat = await chatSuite({ id: "p@1", text: "Hi." }, replying());
    const golden = parseGolden(await read("golden.json"));
    expect(chat.map(({ id, kind, smoke }) => ({ id, kind, smoke }))).toEqual(
      golden.map(({ id, kind, smoke = false }) => ({ id, kind, smoke })),
    );
    expect(await triageSuite()).toHaveLength(
      parseIntake(await read("intake.json")).length,
    );
  });
});

describe("a case's reason", () => {
  const letter = documentCase(
    "letter-1",
    {
      kind: "letter",
      source: "golden",
      fields: { from: "Hannah", to: "Oliver", date: "2026-12-02" },
    },
    { kind: "text", text: "Dear Oliver" },
  );
  const record = JSON.stringify({
    data: {
      from: "Hannah",
      email: null,
      phone: null,
      to: "Olive",
      date: "2026-12-02",
      subject: null,
      summary: "A letter.",
      fields: [],
      requested: [],
    },
    confidence: [],
  });

  it("names the fields a document got wrong", async () => {
    const model = replying('{"kind":"letter","confidence":0.9}', record);
    expect(await letter.score(() => model)).toEqual({
      score: 2 / 3,
      reason: "Wrong: to",
    });
  });

  it("gives a document of the wrong kind 0", async () => {
    const model = replying('{"kind":"email","confidence":0.9}', record);
    expect((await letter.score(() => model)).score).toBe(0);
  });

  it("says what a triage answered", async () => {
    const wifi = triageCase({
      id: "wifi",
      message: "The Wi-Fi is down.",
      team: "it",
      priority: "urgent",
      source: "golden",
    });
    const said = { title: "Wi-Fi", details: "Down", team: "it" };
    const model = replying(JSON.stringify({ ...said, priority: "low" }), "No.");
    expect(await wifi.score(() => model)).toEqual({
      score: 0.5,
      reason: "Said it, low.",
    });
    expect((await wifi.score(() => model)).score).toBe(0);
  });
});
