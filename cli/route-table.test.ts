import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "../src/lib/db.ts";
import { asOwner } from "../src/lib/test-database.ts";
import {
  chatCase,
  documentCase,
  triageCase,
  type Case,
} from "../src/lib/eval-suite.ts";
import type { Route } from "../src/lib/settings.ts";
import { traced } from "../src/lib/tracing.ts";
import { formatRow, measure, metered, parseRoutesArgs } from "./route-table.ts";

type Reply = string | (() => Promise<never>);

/** A model that gives these replies in order, the last one again after them. */
const model = (...replies: Reply[]) => {
  let at = 0;
  return traced(
    new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doGenerate: async () => {
        const reply = replies[Math.min(at++, replies.length - 1)];
        if (typeof reply !== "string") return reply();
        return {
          content: [{ type: "text", text: reply }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: {
              total: 1_000,
              noCache: 1_000,
              cacheRead: 0,
              cacheWrite: 0,
            },
            outputTokens: { total: 100, text: 100, reasoning: 0 },
          },
          warnings: [],
        };
      },
    }),
  );
};
/** What one of those calls costs on Haiku. */
const dollars = (1_000 * 0.1 + 100 * 0.5) / 1_000_000;

const failing = (statusCode: number) => async () => {
  throw new APICallError({
    message: `Failed with ${statusCode}`,
    url: "",
    requestBodyValues: {},
    statusCode,
    // Not retried, so the test doesn't wait.
    isRetryable: false,
  });
};

const triaged = (team: string, priority: string) =>
  JSON.stringify({ title: "A title", details: "Details", team, priority });
const message = {
  id: "wifi",
  message: "The Wi-Fi is down.",
  team: "it" as const,
  priority: "urgent" as const,
  source: "golden" as const,
};
const scoring = (score: Case["score"]): Case => ({
  id: "one",
  kind: "answer",
  smoke: false,
  score,
});
const triageOn = (route: Route, ...replies: Reply[]) =>
  measure({
    task: "triage",
    route,
    meter: metered(model(...replies)),
    cases: [triageCase(message), triageCase(message)],
    atOnce: 1,
  });

beforeEach(async () => {
  await asOwner("truncate traces");
});

describe("parseRoutesArgs", () => {
  it("measures every task on every route twice by default", () => {
    expect(parseRoutesArgs([])).toEqual({
      tasks: ["chat", "extract", "triage"],
      routes: [
        "anthropic/small",
        "anthropic/large",
        "google/small",
        "google/large",
      ],
      runs: 2,
    });
  });

  it("narrows the run with each flag", () => {
    expect(
      parseRoutesArgs(["--task", "chat", "--provider=google", "--runs", "1"]),
    ).toEqual({
      tasks: ["chat"],
      routes: ["google/small", "google/large"],
      runs: 1,
    });
  });

  it.each([
    [["--task", "judge"], /chat, extract, triage, not "judge"/],
    [["--provider", "openai"], /anthropic, google, not "openai"/],
    [["--runs", "0"], /from 1 to 10, not "0"/],
    [["--runs", "1.5"], /whole number/],
    [["--fast"], /--fast/],
  ])("refuses %j with the usage", (argv, reason) => {
    expect(() => parseRoutesArgs(argv)).toThrow(reason);
    expect(() => parseRoutesArgs(argv)).toThrow(/Usage: pnpm routes/);
  });
});

describe("measure", () => {
  it("gives the mean, spread, cost per case and calls, from the traces", async () => {
    const row = await triageOn(
      "anthropic/small",
      triaged("it", "urgent"),
      triaged("it", "low"),
    );

    expect(row).toMatchObject({
      task: "triage",
      route: "anthropic/small",
      mean: 0.75,
      sd: 0.25,
      p95: expect.any(Number),
      calls: 2,
    });
    expect("dollarsPerCase" in row && row.dollarsPerCase).toBeCloseTo(dollars);
    expect(await query("select distinct person from traces")).toEqual([
      { person: "routes" },
    ]);
  });

  it("scores an answer that isn't a triage 0", async () => {
    expect(await triageOn("google/small", "Sorry, no.")).toMatchObject({
      mean: 0,
      calls: 2,
    });
  });

  it("keeps the judge off the bill, though it's the same model", async () => {
    const golden = {
      id: "one",
      kind: "answer" as const,
      question: "How?",
      criteria: "Right.",
      mustNotContain: ["wrong"],
      source: "golden" as const,
    };
    const row = await measure({
      task: "chat",
      route: "anthropic/small",
      meter: metered(model("Like this.")),
      cases: [
        chatCase(
          golden,
          { id: "workbot/system@code", text: "Hi." },
          model('{"score":0.5,"reason":"Half."}'),
        ),
      ],
      atOnce: 1,
    });

    expect(row).toMatchObject({ mean: 0.5, calls: 1 });
    expect("dollarsPerCase" in row && row.dollarsPerCase).toBeCloseTo(dollars);
    expect(await query("select name from traces order by name")).toEqual([
      { name: "eval" },
      { name: "judge" },
    ]);
  });

  it.each([
    ["letter", 0],
    ["email", 2 / 3],
  ])(
    "scores an email told as %s %d, for 2 of 3 fields right",
    async (kind, mean) => {
      const record = {
        from: "Dana",
        email: null,
        phone: null,
        to: [],
        subject: "Chairs",
        intent: "request",
        actions: [],
        urgency: "high",
      };
      const row = await measure({
        task: "extract",
        route: "anthropic/small",
        meter: metered(
          model(
            JSON.stringify({ kind, confidence: 0.9 }),
            JSON.stringify({ data: record, confidence: [] }),
          ),
        ),
        cases: [
          documentCase(
            "email-1",
            {
              kind: "email",
              source: "golden",
              fields: { from: "Dana", subject: "Chairs", intent: "complaint" },
            },
            { kind: "text", text: "From: Dana" },
          ),
        ],
        atOnce: 1,
      });

      expect(row).toMatchObject({ mean, calls: 2 });
    },
  );

  it.each([
    ["free limit reached", failing(429)],
    ["overloaded", failing(503)],
    [
      "too slow",
      async () => {
        throw new DOMException("Timed out", "TimeoutError");
      },
    ],
  ])("marks a Google route as %s and stops its cases", async (reason, fail) => {
    expect(await triageOn("google/large", fail)).toEqual({
      task: "triage",
      route: "google/large",
      reason,
    });
    expect(await query("select 1 from traces")).toHaveLength(1);
  });

  it.each([
    ["Google's bad key", "google/small", 400],
    ["Anthropic's rate limit", "anthropic/small", 429],
    ["Anthropic's outage", "anthropic/small", 503],
  ] as const)("fails on %s", async (_, route, status) => {
    await expect(triageOn(route, failing(status))).rejects.toThrow(
      `Failed with ${status}`,
    );
  });

  it("fails on a slow judge, which says nothing about the route", async () => {
    await expect(
      measure({
        task: "chat",
        route: "google/small",
        meter: metered(model("Yes.")),
        cases: [
          scoring(async () => {
            throw new DOMException("Timed out", "TimeoutError");
          }),
        ],
        atOnce: 1,
      }),
    ).rejects.toThrow("Timed out");
  });

  it("fails when a call left no trace", async () => {
    await expect(
      measure({
        task: "triage",
        route: "anthropic/small",
        // Not traced, as when the database didn't answer.
        meter: metered(
          new MockLanguageModelV4({
            modelId: "claude-haiku-5-5",
            doGenerate: failing(400),
          }) as never,
        ),
        cases: [
          scoring(async (modelFor) => {
            await triageCase(message)
              .score(modelFor)
              .catch(() => {});
            return { score: 1, reason: "Fine." };
          }),
        ],
        atOnce: 1,
      }),
    ).rejects.toThrow(/made 1 calls, but the database has 0 traces/);
  });
});

describe("measure, without a price", () => {
  it("fails when a call that worked has none", async () => {
    const unlisted = traced(
      new MockLanguageModelV4({
        modelId: "a-model-with-no-price",
        doGenerate: async () => ({
          content: [{ type: "text", text: triaged("it", "urgent") }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        }),
      }),
    );
    await expect(
      measure({
        task: "triage",
        route: "google/small",
        meter: metered(unlisted),
        cases: [triageCase(message)],
        atOnce: 1,
      }),
    ).rejects.toThrow(/calls that worked with no price \(1\)/);
  });
});

describe("metered", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts calls apart, is ready when the next may start, and counts them", async () => {
    vi.useFakeTimers();
    const begin = Date.now();
    const starts: number[] = [];
    const meter = metered(
      new MockLanguageModelV4({
        doGenerate: async () => {
          starts.push(Date.now() - begin);
          throw new Error("Enough.");
        },
      }) as never,
      1_000,
    );
    const calls = Promise.allSettled(
      [1, 2, 3].map(() => meter.model.doGenerate({ prompt: [] })),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await calls;
    let ready = false;
    const waiting = meter.ready().then(() => (ready = true));
    await vi.advanceTimersByTimeAsync(999);

    expect(starts).toEqual([0, 1_000, 2_000]);
    expect(meter.calls()).toBe(3);
    expect(ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(ready).toBe(true);
  });
});

describe("measure, on a paced route", () => {
  it("waits before each case starts, not inside its time limit", async () => {
    const events: string[] = [];
    const meter = {
      ...metered(model("Yes.")),
      ready: async () => events.push("ready"),
    };
    const one = scoring(async () => {
      events.push("case");
      return { score: 1, reason: "Fine." };
    });
    await measure({
      task: "triage",
      route: "google/small",
      meter,
      cases: [one, one],
      atOnce: 1,
    });

    expect(events.slice(0, 4)).toEqual(["ready", "case", "ready", "case"]);
  });

  it("bills each task its own calls on a shared meter", async () => {
    const meter = metered(model(triaged("it", "urgent")));
    const run = () =>
      measure({
        task: "triage",
        route: "google/small",
        meter,
        cases: [triageCase(message)],
        atOnce: 1,
      });

    expect(await run()).toMatchObject({ calls: 1 });
    // Another name, as another task's calls have.
    await query("update traces set name = 'other'");
    expect(await run()).toMatchObject({ calls: 1 });
  });
});

describe("formatRow", () => {
  it("prints a measured route, and why another has no numbers", () => {
    const route = { task: "chat", route: "anthropic/small" } as const;
    expect(
      formatRow({
        ...route,
        mean: 0.834,
        sd: 0.26,
        dollarsPerCase: 0.00081,
        p95: 3373.4,
        calls: 76,
      }),
    ).toBe("| chat | anthropic/small | 0.83 | 0.26 | $0.0008 | 3373 | 76 |");
    expect(formatRow({ ...route, reason: "no key" })).toBe(
      "| chat | anthropic/small | no key |  |  |  |  |",
    );
  });
});
