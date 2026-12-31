import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";

import { query } from "../src/lib/db.ts";
import { asOwner } from "../src/lib/test-database.ts";
import { createRequest } from "../src/lib/requests/store.ts";
import {
  chatCandidates,
  documentCandidates,
  parseGenerateArgs,
  requestCandidates,
  triageCandidates,
} from "./candidates.ts";

/** A model that always replies with this JSON. */
const replying = (value: unknown) =>
  new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: JSON.stringify(value) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    }),
  });

describe("parseGenerateArgs", () => {
  it("reads the task and count", () => {
    expect(parseGenerateArgs(["--task", "chat", "--count", "12"])).toEqual({
      task: "chat",
      count: 12,
    });
  });

  it.each([
    [["--count", "1"], /--task must be one of chat, extract, triage/],
    [["--task", "all", "--count", "1"], /not "all"/],
    [["--task", "chat"], /--count must be/],
    [["--task", "chat", "--count", "0"], /from 1 to 50, not "0"/],
    [["--task", "chat", "--count", "51"], /not "51"/],
  ])("refuses %j with the usage", (argv, reason) => {
    expect(() => parseGenerateArgs(argv)).toThrow(reason);
    expect(() => parseGenerateArgs(argv)).toThrow(/Usage: pnpm eval:generate/);
  });
});

describe("chatCandidates", () => {
  const drafted = {
    kind: "answer",
    question: "How long?",
    criteria: "Says 30 days.",
    mustNotContain: ["within 60 days"],
  };

  it("drafts one case per document the web chat answers from", async () => {
    const model = replying(drafted);
    const { drafts: cases } = await chatCandidates(2, model);

    expect(cases).toHaveLength(2);
    expect(new Set(cases.map(({ id }) => id)).size).toBe(2);
    expect(cases[0]).toMatchObject({ ...drafted, source: "synthetic" });
    expect(JSON.stringify(model.doGenerateCalls[0].prompt)).toMatch(
      /(faq|policies|people|it|manuals)\//,
    );
  });

  it("refuses more cases than there are documents, before any call", async () => {
    const model = replying(drafted);
    await expect(chatCandidates(53, model)).rejects.toThrow(/at most 52/);
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});

describe("requestCandidates", () => {
  beforeEach(async () => {
    await asOwner("truncate requests cascade");
  });

  it("copies the latest requests with details, but none made from a document or too short to triage", async () => {
    const save = (title: string, details: string) =>
      createRequest({ title, details, team: "it", priority: "high" });
    await save("Old laptop", "It no longer starts.");
    const filed = await save("Pay an invoice", "Due on Friday.");
    await query(
      `insert into documents (request_id, kind, name, data, confidence, review)
       values ($1, 'invoice', 'a.pdf', '{}', '{}', '[]')`,
      [filed.id],
    );
    await save("New laptop", "Mine is slow.");
    await save("VPN", "down");

    expect(await requestCandidates(5)).toEqual([
      {
        id: "request-1",
        message: "New laptop\n\nMine is slow.",
        team: "it",
        priority: "high",
        source: "trace",
      },
      expect.objectContaining({
        id: "request-2",
        message: "Old laptop\n\nIt no longer starts.",
      }),
    ]);
    expect(await requestCandidates(1)).toHaveLength(1);
  });

  it("gives none when there are none", async () => {
    expect(await requestCandidates(5)).toEqual([]);
  });
});

describe("triageCandidates", () => {
  it("drafts a message per team and priority, in order, and starts again", async () => {
    const model = replying({ message: "The printer is out of paper." });
    const known = [
      { team: "operations" as const, message: "Known one." },
      { team: "it" as const, message: "Another team's." },
    ];
    const { drafts: cases } = await triageCandidates(25, model, known);

    expect(new Set(cases.slice(0, 24).map(({ id }) => id)).size).toBe(24);
    expect(cases[24]).toMatchObject({
      id: `${cases[0].id}-2`,
      team: cases[0].team,
      priority: cases[0].priority,
      source: "synthetic",
    });
    const prompt = JSON.stringify(
      model.doGenerateCalls.find((call) =>
        JSON.stringify(call.prompt).includes('team\\":\\"operations'),
      )?.prompt,
    );
    expect(prompt).toContain("Known one.");
    expect(prompt).not.toContain("Another team's.");
  });
});

describe("documentCandidates", () => {
  const record = {
    vendor: "Harbor",
    email: null,
    phone: null,
    number: "1",
    issueDate: null,
    dueDate: null,
    currency: "USD",
    lines: [],
    subtotal: null,
    tax: null,
    total: 5,
    terms: null,
  };

  it("numbers a document after the ones there are", async () => {
    const html = "<p>Invoice 1</p>";
    expect(
      (
        await documentCandidates(1, replying({ html, record }), [
          "invoice-9",
          "invoice-10",
          "email-12",
        ])
      ).drafts,
    ).toEqual([
      {
        name: "invoice-11",
        html,
        label: { kind: "invoice", fields: record, source: "synthetic" },
      },
    ]);
  });

  it("keeps the drafts that worked when others fail, and goes on", async () => {
    // The record fits only an invoice, the first of each 4 kinds.
    const model = replying({ html: "<p>1</p>", record });
    const { drafts, failures } = await documentCandidates(8, model, []);

    expect(drafts.map(({ name }) => name)).toEqual(["invoice-1", "invoice-2"]);
    expect(failures).toHaveLength(6);
  });

  it("stops once 4 drafts in a row all fail", async () => {
    const model = replying({ html: "" });
    const { drafts, failures } = await documentCandidates(8, model, []);

    expect(drafts).toEqual([]);
    expect(failures).toHaveLength(4);
    expect(model.doGenerateCalls).toHaveLength(4);
  });
});
