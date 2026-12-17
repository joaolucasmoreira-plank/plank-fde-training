import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import type { Kind } from "../src/lib/document-model";
import type { Usage } from "../src/lib/extract";
import { parseExpected, runEval, same, type Label } from "./extraction-eval";

describe("same", () => {
  it("matches numbers and dates exactly", () => {
    expect(same(2592, 2592)).toBe(true);
    expect(same(2592, 2592.01)).toBe(false);
    expect(same(2592, "2592")).toBe(false);
    expect(same("2026-12-02", "2026-12-02")).toBe(true);
    expect(same("2026-12-02", "2026-12-20")).toBe(false);
    expect(same("2026-12-02", "December 2, 2026")).toBe(false);
  });

  it("matches text regardless of case and spacing, and when one holds the other", () => {
    expect(same("Net 30", "net  30")).toBe(true);
    expect(
      same(
        "Harbor Light Electrical",
        "Accounts receivable, Harbor Light Electrical <ar@harborlight.example>",
      ),
    ).toBe(true);
    expect(
      same("Senior Backend Engineer (Payments)", "Senior Backend Engineer"),
    ).toBe(true);
    expect(same("Barista", "Waiter")).toBe(false);
    expect(same("Barista", "")).toBe(false);
  });

  it("matches a list with the same items in any order", () => {
    expect(same(["a@x.test", "b@x.test"], ["B@x.test", "a@x.test"])).toBe(true);
    expect(same(["a@x.test", "b@x.test"], ["a@x.test"])).toBe(false);
    expect(same(["a@x.test", "a@x.test"], ["a@x.test", "c@x.test"])).toBe(
      false,
    );
    expect(same([], [])).toBe(true);
  });

  it("matches a list whatever the order when one item holds another", () => {
    const expected = ["Alex", "Alex Smith"];
    expect(same(expected, ["Alex Smith", "Alex Jones"])).toBe(true);
    expect(same(expected, ["Alex Jones", "Alex Smith"])).toBe(true);
    expect(same(expected, ["Alex Smith Jr.", "Alex Jones"])).toBe(true);
    expect(same(expected, ["Alex Jones", "Alex Smith Jr."])).toBe(true);
    expect(same(expected, ["Alex Jones", "Sam Smith"])).toBe(false);
  });

  it("matches an object on the keys the expected one names", () => {
    expect(
      same(
        { description: "Espresso", amount: 14 },
        { description: "Espresso x2", quantity: 2, unitPrice: 7, amount: 14 },
      ),
    ).toBe(true);
    expect(same({ amount: 14 }, { amount: 15 })).toBe(false);
    expect(same({ amount: 14 }, [14])).toBe(false);
  });

  it("matches a null only with a null", () => {
    expect(same(null, null)).toBe(true);
    expect(same(null, "")).toBe(false);
    expect(same(null, 0)).toBe(false);
    expect(same(null, [])).toBe(false);
    expect(same("Net 30", null)).toBe(false);
    expect(same({ min: 19 }, null)).toBe(false);
  });
});

describe("parseExpected", () => {
  const label = {
    kind: "job",
    fields: { title: "Barista", company: "Northwind", workplace: "onsite" },
  };

  it("takes a label for each document", () => {
    expect(parseExpected({ "job-1": label }, ["job-1"])).toEqual({
      "job-1": label,
    });
  });

  it.each([
    [{}, /job-1 has no label/],
    [
      { "job-1": label, "job-2": label },
      /job-2 is labeled, but there's no such document/,
    ],
    [{ "job-1": { ...label, kind: "memo" } }, /kind/],
    [
      {
        "job-1": {
          ...label,
          fields: { title: "Barista", vendor: "X", total: 1 },
        },
      },
      /job has no field vendor/,
    ],
    [
      { "job-1": { ...label, fields: { title: "Barista" } } },
      /at least 3 fields/,
    ],
    [{ "job-1": { ...label, notes: "x" } }, /notes/],
  ])("refuses %j", (json, reason) => {
    expect(() => parseExpected(json, ["job-1"])).toThrow(reason);
  });

  it("accepts the real expected.json with its 18 documents", async () => {
    const folder = path.join(import.meta.dirname, "../content/eval/documents");
    const documents = (await readdir(folder))
      .filter((file) => file.endsWith(".html"))
      .map((file) => file.slice(0, -".html".length));
    const labels = parseExpected(
      JSON.parse(await readFile(path.join(folder, "expected.json"), "utf8")),
      documents,
    );
    const count = (kind: Kind) =>
      Object.values(labels).filter((label) => label.kind === kind).length;
    expect(documents).toHaveLength(18);
    expect([
      count("invoice"),
      count("email"),
      count("job"),
      count("letter"),
    ]).toEqual([5, 5, 5, 3]);
  });
});

describe("runEval", () => {
  const labels: Record<string, Label> = {
    "email-1": {
      kind: "email",
      fields: {
        from: "Dana",
        subject: "Broken chairs",
        intent: "complaint",
        urgency: "high",
      },
    },
    "letter-1": {
      kind: "letter",
      fields: { from: "Hannah", to: "Oliver", date: "2026-12-02" },
    },
  };

  const email = {
    from: "Dana Reyes",
    to: [],
    subject: "broken chairs",
    intent: "request",
    actions: [],
    urgency: "high",
  };
  const answer = (data: object) =>
    JSON.stringify({
      data,
      confidence: Object.keys(data).map((field) => ({ field, score: 1 })),
    });

  /** A model that tells the kind or extracts, by which output its call asks for. */
  function model(replies: Record<string, string[]>) {
    const next: Record<string, number> = {};
    return new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doGenerate: async ({ prompt }) => {
        const document = JSON.stringify(prompt).includes("Hannah")
          ? "letter-1"
          : "email-1";
        const telling = JSON.stringify(prompt).includes(
          "which kind of document",
        );
        const key = `${document}:${telling ? "kind" : "record"}`;
        const text =
          replies[key][
            Math.min(
              (next[key] = (next[key] ?? -1) + 1),
              replies[key].length - 1,
            )
          ];
        return {
          content: [{ type: "text", text }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: {
              total: 100,
              noCache: 100,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 20, text: 20, reasoning: undefined },
          },
          warnings: [],
        };
      },
    });
  }

  it("says why when the model couldn't tell the kind, and still scores the fields", async () => {
    const lines: string[] = [];
    await runEval({
      labels: { "email-1": labels["email-1"] },
      render: async () => ({ kind: "text", text: "From: Dana" }),
      model: model({
        "email-1:kind": ['{"result":"memo"}'],
        "email-1:record": [answer(email)],
      }),
      print: (line) => lines.push(line),
    });
    expect(lines[2]).toBe(
      "| email-1 | none (expected email) | 3/4 | Kind: The model didn't answer one of invoice, email, letter, job.; intent |",
    );
  });

  it("stops the run on an error that isn't a bad answer, such as an API failure", async () => {
    const lines: string[] = [];
    const failing = new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doGenerate: async () => {
        throw new Error("401 invalid x-api-key");
      },
    });
    await expect(
      runEval({
        labels,
        render: async () => ({ kind: "text", text: "From: Dana" }),
        model: failing,
        print: (line) => lines.push(line),
      }),
    ).rejects.toThrow("401 invalid x-api-key");
    expect(lines).toHaveLength(2);
  });

  it("prints a header, a row per document and the total", async () => {
    const lines: string[] = [];
    const spent: Usage[] = [];
    const rendered: string[] = [];
    const scores = await runEval({
      labels,
      render: async (name, kind) => {
        rendered.push(`${name} as ${kind}`);
        return {
          kind: "text",
          text: name === "letter-1" ? "Dear Oliver, Hannah" : "From: Dana",
        };
      },
      model: model({
        "email-1:kind": ['{"result":"letter"}'],
        "email-1:record": [answer(email)],
        "letter-1:kind": ['{"result":"letter"}'],
        // Never fits the letter schema, so it scores 0 with the reason.
        "letter-1:record": [answer({ from: "Hannah" })],
      }),
      spent,
      print: (line) => lines.push(line),
    });

    expect(rendered).toEqual(["email-1 as email", "letter-1 as letter"]);
    expect(lines[0]).toBe("| Document | Kind | Fields right | Wrong |");
    expect(lines[1]).toBe("| --- | --- | --- | --- |");
    expect(lines[2]).toBe(
      "| email-1 | letter (expected email) | 3/4 | intent |",
    );
    expect(lines[3]).toMatch(
      /^\| letter-1 \| letter \| 0\/3 \| The model's answer didn't match the schema after 3 attempts: .+ \|$/,
    );
    expect(lines.slice(4)).toEqual([
      "",
      "1 of 2 kinds right; 3 of 7 fields right (43%)",
    ]);
    expect(scores.map((score) => score.right)).toEqual([3, 0]);
    // 2 kinds, 1 email and 3 failed letters.
    expect(spent).toHaveLength(6);
  });
});
