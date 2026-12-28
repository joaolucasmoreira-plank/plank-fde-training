import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import type { Usage } from "../src/lib/models";
import type { Label } from "../src/lib/eval-documents";
import { runEval } from "./extraction-eval";

describe("runEval", () => {
  const source = (text: string) => ({ kind: "text" as const, text });
  const labels: Record<string, Label> = {
    "email-1": {
      kind: "email",
      source: "golden",
      fields: {
        from: "Dana",
        subject: "Broken chairs",
        intent: "complaint",
        urgency: "high",
      },
    },
    "letter-1": {
      kind: "letter",
      source: "golden",
      fields: { from: "Hannah", to: "Oliver", date: "2026-12-02" },
    },
  };

  const email = {
    from: "Dana Reyes",
    email: null,
    phone: null,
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

  /** One model for both tasks, telling the kind or extracting by which output its call asks for. */
  function models(replies: Record<string, string[]>) {
    const next: Record<string, number> = {};
    const model = new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doGenerate: async ({ prompt }) => {
        const sent = JSON.stringify(prompt);
        const document = sent.includes("Hannah")
          ? "letter-1"
          : sent.includes("Mini-PRD")
            ? "other-1"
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
    return { triage: model, extract: model };
  }

  it("says why when the model couldn't tell the kind, and still scores the fields", async () => {
    const lines: string[] = [];
    await runEval({
      labels: { "email-1": labels["email-1"] },
      sources: { "email-1": source("From: Dana") },
      models: models({
        "email-1:kind": ['{"kind":"memo","confidence":0.9}'],
        "email-1:record": [answer(email)],
      }),
      print: (line) => lines.push(line),
    });
    expect(lines[2]).toBe(
      "| email-1 | no answer (expected email) | 3/4 | Kind: The model didn't answer one of invoice, email, letter, job or none, with a confidence from 0 to 1.; intent |",
    );
  });

  it("scores a real document WorkBot would refuse as none, with the kind it was unsure of, and still scores its fields", async () => {
    const lines: string[] = [];
    await runEval({
      labels: { "email-1": labels["email-1"] },
      sources: { "email-1": source("From: Dana") },
      models: models({
        "email-1:kind": ['{"kind":"email","confidence":0.62}'],
        "email-1:record": [answer(email)],
      }),
      print: (line) => lines.push(line),
    });
    expect(lines[2]).toBe(
      "| email-1 | none (expected email) | 3/4 | Kind: email at 0.62; intent |",
    );
    expect(lines[4]).toBe(
      "0 of 1 kinds right; 0 of 0 refused; 3 of 4 fields right (75%)",
    );
  });

  it("only tells a document labeled none, and counts it when WorkBot refuses it", async () => {
    const lines: string[] = [];
    const spent: Usage[] = [];
    const scores = await runEval({
      labels: {
        "other-1": { kind: "none", source: "golden" },
        "other-2": { kind: "none", source: "golden" },
      },
      sources: {
        "other-1": source("Mini-PRD"),
        "other-2": source("Dear Oliver, Hannah"),
      },
      models: models({
        "other-1:kind": ['{"kind":"none","confidence":0.9}'],
        "letter-1:kind": ['{"kind":"letter","confidence":0.8}'],
      }),
      spent,
      print: (line) => lines.push(line),
    });
    expect(lines.slice(2)).toEqual([
      "| other-1 | none 0.90 | 0/0 | - |",
      "| other-2 | letter 0.80 (expected none) | 0/0 | - |",
      "",
      "0 of 0 kinds right; 1 of 2 refused; 0 of 0 fields right (0%)",
    ]);
    expect(scores.map((score) => score.told)).toEqual(["none", "letter"]);
    expect(spent).toHaveLength(2);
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
        sources: { "email-1": source("From: Dana") },
        models: { triage: failing, extract: failing },
        print: (line) => lines.push(line),
      }),
    ).rejects.toThrow("401 invalid x-api-key");
    expect(lines).toHaveLength(2);
  });

  it("prints a header, a row per document and the total", async () => {
    const lines: string[] = [];
    const spent: Usage[] = [];
    const scores = await runEval({
      labels,
      sources: {
        "email-1": source("From: Dana"),
        "letter-1": source("Dear Oliver, Hannah"),
      },
      models: models({
        "email-1:kind": ['{"kind":"letter","confidence":0.9}'],
        "email-1:record": [answer(email)],
        "letter-1:kind": ['{"kind":"letter","confidence":0.95}'],
        // Never fits the letter schema, so it scores 0 with the reason.
        "letter-1:record": [answer({ from: "Hannah" })],
      }),
      spent,
      print: (line) => lines.push(line),
    });

    expect(lines[0]).toBe("| Document | Kind | Fields right | Wrong |");
    expect(lines[1]).toBe("| --- | --- | --- | --- |");
    expect(lines[2]).toBe(
      "| email-1 | letter 0.90 (expected email) | 3/4 | intent |",
    );
    expect(lines[3]).toMatch(
      /^\| letter-1 \| letter 0\.95 \| 0\/3 \| The model's answer didn't match the schema after 3 attempts: .+ \|$/,
    );
    expect(lines.slice(4)).toEqual([
      "",
      "1 of 2 kinds right; 0 of 0 refused; 3 of 7 fields right (43%)",
    ]);
    expect(scores.map((score) => score.right)).toEqual([3, 0]);
    // 2 kinds, 1 email and 3 failed letters.
    expect(spent).toHaveLength(6);
  });
});
