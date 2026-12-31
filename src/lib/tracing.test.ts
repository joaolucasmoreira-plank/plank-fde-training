import { generateText, isStepCount, streamText, tool } from "ai";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import * as db from "./db.ts";
import { asOwner } from "./test-database.ts";
import { query } from "./db.ts";
import { cleanSavedErrors } from "./redact.ts";
import {
  recordTrace,
  spend,
  traced,
  traceSummary,
  traceTotals,
  unsavedTraces,
  withTrace,
} from "./tracing.ts";

type Options = NonNullable<
  ConstructorParameters<typeof MockLanguageModelV4>[0]
>;
type Part =
  Awaited<
    ReturnType<MockLanguageModelV4["doStream"]>
  >["stream"] extends ReadableStream<infer P>
    ? P
    : never;

const usage = {
  inputTokens: {
    total: 1_000,
    noCache: 200,
    cacheRead: 700,
    cacheWrite: 100,
  },
  outputTokens: { total: 100, text: 100, reasoning: 0 },
};
// On Haiku, $0.10 in and $0.50 out per million: 200 at the full price, 700 at a
// tenth, 100 at 1.25 times, and 100 out.
const dollars = (0.1 * (200 + 700 / 10 + 100 * 1.25) + 0.5 * 100) / 1_000_000;

const haiku = (options: Options) =>
  traced(new MockLanguageModelV4({ modelId: "claude-haiku-5-5", ...options }));

const finish = (unified: "stop" | "tool-calls" = "stop"): Part => ({
  type: "finish",
  finishReason: { unified, raw: undefined },
  usage,
});
const said = (text: string): Part[] => [
  { type: "text-start", id: "1" },
  { type: "text-delta", id: "1", delta: text },
  { type: "text-end", id: "1" },
];
const streamOf = (...chunks: Part[]) => ({
  stream: simulateReadableStream({ chunks }),
});

/** A stream that says one word, then never ends unless the call is aborted. */
const hanging = (signal: AbortSignal | undefined) => ({
  stream: new ReadableStream<Part>({
    start(controller) {
      for (const part of said("Hel")) controller.enqueue(part);
      signal?.addEventListener("abort", () => controller.error(signal.reason));
    },
  }),
});

const chat = { person: "ada@example.com", name: "chat", prompt: "p@1" };
const rows = () => query("select * from traces order by seq");

beforeEach(async () => {
  await asOwner("truncate traces");
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("traced", () => {
  it("saves a call with its person, tokens, cached tokens, dollars and time", async () => {
    const model = haiku({
      doGenerate: {
        content: [{ type: "text", text: "Hello" }],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      },
    });

    await withTrace(chat, () => generateText({ model, prompt: "Hi" }));

    const [row] = await rows();
    expect(row).toMatchObject({
      ...chat,
      model: "claude-haiku-5-5",
      input: 1_000,
      output: 100,
      cached: 700,
      ok: true,
      stopped: false,
      error: null,
    });
    expect(row.dollars).toBeCloseTo(dollars, 12);
    expect(row.ms).toBeGreaterThanOrEqual(0);
  });

  it("saves a stream once, though it's read after withTrace returned", async () => {
    const model = haiku({ doStream: streamOf(...said("Hello"), finish()) });

    const result = withTrace(chat, () => streamText({ model, prompt: "Hi" }));
    expect(await result.text).toBe("Hello");

    const saved = await rows();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ ...chat, input: 1_000, cached: 700 });
    expect(saved[0].dollars).toBeCloseTo(dollars, 12);
  });

  it("charges every round of a reply that uses tools to the same person", async () => {
    let round = 0;
    const model = haiku({
      doStream: async () =>
        ++round === 1
          ? streamOf(
              {
                type: "tool-call",
                toolCallId: "1",
                toolName: "look",
                input: "{}",
              },
              finish("tool-calls"),
            )
          : streamOf(...said("Found"), finish()),
    });
    const look = tool({
      inputSchema: z.object({}),
      execute: async () => "a fact",
    });

    const result = withTrace(chat, () =>
      streamText({
        model,
        prompt: "Hi",
        tools: { look },
        stopWhen: isStepCount(3),
      }),
    );
    expect(await result.text).toBe("Found");

    expect(await rows()).toMatchObject([chat, chat]);
  });

  it("saves a failing call as failed, and still throws", async () => {
    const model = haiku({
      doGenerate: async () => {
        throw new Error("overloaded");
      },
    });

    await expect(
      withTrace(chat, () => generateText({ model, prompt: "Hi" })),
    ).rejects.toThrow("overloaded");

    expect(await rows()).toMatchObject([
      {
        ...chat,
        ok: false,
        stopped: false,
        error: "overloaded",
        dollars: null,
      },
    ]);
  });

  it("saves a stream that never starts, and one that breaks partway, as failed", async () => {
    const refused = haiku({
      doStream: async () => {
        throw new Error("no stream");
      },
    });
    const broken = haiku({
      doStream: streamOf(...said("Hel"), {
        type: "error",
        error: new Error("cut off"),
      }),
    });

    for (const model of [refused, broken]) {
      const result = withTrace(chat, () =>
        streamText({ model, prompt: "Hi", maxRetries: 0, onError: () => {} }),
      );
      await result.consumeStream({ onError: () => {} });
    }

    expect(await rows()).toMatchObject([
      { ok: false, error: "no stream" },
      { ok: false, error: "cut off" },
    ]);
  });

  it("saves a stream that ends without finishing as failed", async () => {
    const model = haiku({ doStream: streamOf(...said("Hel")) });
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
    });

    await stream.pipeTo(new WritableStream());

    expect(await rows()).toMatchObject([
      {
        ok: false,
        stopped: false,
        error: "The reply ended before it finished",
        dollars: null,
      },
    ]);
  });

  it("keeps a failure when the reader leaves after it", async () => {
    const failed: Part = { type: "error", error: new Error("cut off") };
    const model = haiku({
      // Breaks, then never ends by itself.
      doStream: {
        stream: new ReadableStream<Part>({
          start: (controller) => controller.enqueue(failed),
        }),
      },
    });
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
    });

    const reader = stream.getReader();
    expect((await reader.read()).value).toBe(failed);
    await reader.cancel();

    expect(await rows()).toMatchObject([
      { ok: false, stopped: false, error: "cut off" },
    ]);
  });

  it("saves a reply the person stops as stopped, not as a failure", async () => {
    const model = haiku({
      doStream: async ({ abortSignal }) => hanging(abortSignal),
    });
    const stop = new AbortController();

    const result = withTrace(chat, () =>
      streamText({ model, prompt: "Hi", abortSignal: stop.signal }),
    );
    for await (const part of result.stream) {
      if (part.type === "text-delta") stop.abort();
    }

    await vi.waitFor(async () =>
      expect(await rows()).toMatchObject([
        { ...chat, ok: true, stopped: true, error: null, input: null },
      ]),
    );
  });

  it("keeps the server running until a stopped reply's trace is saved", async () => {
    const model = haiku({
      doStream: async ({ abortSignal }) => hanging(abortSignal),
    });
    const stop = new AbortController();
    const kept: Promise<void>[] = [];

    const result = withTrace(
      { ...chat, keepAlive: (saved) => kept.push(saved) },
      () => streamText({ model, prompt: "Hi", abortSignal: stop.signal }),
    );
    for await (const part of result.stream) {
      if (part.type === "text-delta") stop.abort();
    }

    expect(kept).toHaveLength(1);
    await kept[0];
    expect(await rows()).toMatchObject([{ ...chat, stopped: true }]);
  });

  it("saves a stopped reply even when its model ignores the stop", async () => {
    const model = haiku({ doStream: async () => hanging(undefined) });
    const stop = new AbortController();

    const result = withTrace(chat, () =>
      streamText({ model, prompt: "Hi", abortSignal: stop.signal }),
    );
    for await (const part of result.stream) {
      if (part.type === "text-delta") stop.abort();
    }

    await vi.waitFor(async () =>
      expect(await rows()).toMatchObject([{ stopped: true }]),
    );
  });

  it("saves a timeout as a failure", async () => {
    const model = haiku({
      doGenerate: ({ abortSignal }) =>
        new Promise((_, reject) =>
          abortSignal?.addEventListener("abort", () =>
            reject(abortSignal.reason),
          ),
        ),
    });

    await expect(
      withTrace(chat, () =>
        generateText({
          model,
          prompt: "Hi",
          abortSignal: AbortSignal.timeout(5),
        }),
      ),
    ).rejects.toThrow();

    expect(await rows()).toMatchObject([{ ok: false, stopped: false }]);
  });

  it("answers even when the trace can't be saved, and logs why", async () => {
    vi.spyOn(db, "query").mockRejectedValue(new Error("database down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const model = haiku({ doStream: streamOf(...said("Hello"), finish()) });

    expect(await streamText({ model, prompt: "Hi" }).text).toBe("Hello");
    expect(log).toHaveBeenCalledWith(
      "A model call's trace wasn't saved:",
      "database down",
    );
  });
});

describe("withTrace", () => {
  const call = () =>
    generateText({
      model: haiku({
        doGenerate: {
          content: [{ type: "text", text: "Hello" }],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        },
      }),
      prompt: "Hi",
    });

  it("takes what it leaves out from the one around it, and unknown without one", async () => {
    await withTrace({ person: "api" }, () =>
      withTrace({ name: "intake", prompt: "workbot/intake@1" }, call),
    );
    await call();

    expect(await rows()).toMatchObject([
      { person: "api", name: "intake", prompt: "workbot/intake@1" },
      { person: "unknown", name: "unknown", prompt: "unknown" },
    ]);
  });
});

describe("recordTrace", () => {
  const trace = { ...chat, model: "claude-haiku-5-5", ms: 10 };

  it("gives up on a database that doesn't answer", async () => {
    vi.spyOn(db, "query").mockReturnValue(new Promise(() => {}));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const before = unsavedTraces();
    await recordTrace(trace, 5);

    expect(unsavedTraces()).toBe(before + 1);
    expect(log).toHaveBeenCalledWith(
      "A model call's trace wasn't saved:",
      "no answer within 5 ms",
    );
  });

  it("keeps no more than an error's name when its message quotes the reply", async () => {
    const quoting = new Error("JSON parsing failed: Text: my salary is");
    quoting.name = "AI_JSONParseError";

    await recordTrace({ ...trace, error: quoting });

    expect((await rows())[0].error).toBe("AI_JSONParseError");
  });
});

describe("a failed call's error", () => {
  const trace = { ...chat, model: "claude-haiku-5-5", ms: 10 };

  it("is saved with labels for personal data, and still says what went wrong", async () => {
    const model = haiku({
      doGenerate: async () => {
        throw new Error(
          "400 messages.0: can't read 'Call Ana on +1 209-555-0147 or ana@example.com'",
        );
      },
    });
    await expect(
      generateText({ model, prompt: "Hi", maxRetries: 0 }),
    ).rejects.toThrow("ana@example.com");

    const error = "400 messages.0: can't read 'Call Ana on [phone] or [email]'";
    expect(await rows()).toMatchObject([{ error, redacted: true }]);
    expect((await traceSummary(1)).latest[0].error).toBe(error);
  });

  it("is cleaned before it's cut", async () => {
    const text = `${"x".repeat(490)} ana.maria@example.com`;
    await recordTrace({ ...trace, error: new Error(text) });
    expect((await rows())[0].error).toBe(`${"x".repeat(490)} [email]`);
  });
});

describe("cleaning the errors saved before", () => {
  const save = (error: string | null) =>
    query(
      `insert into traces (person, name, prompt, model, ok, error)
       values ('ana@example.com', 'chat', 'p@1', 'm', $1::text is null, $1)`,
      [error],
    );
  const errors = async () => (await rows()).map(({ error }) => error);

  it("replaces personal data once, and drops the end of one that was cut", async () => {
    await save("Refused ana@example.com");
    await save(`${"x ".repeat(245)}ana@exampl`);
    // Cut inside an emoji, which Postgres would refuse.
    await save(`${"y".repeat(459)}😀${"y".repeat(39)}`);
    await save(null);

    await cleanSavedErrors(query);
    const cleaned = [
      "Refused [email]",
      "x ".repeat(229) + "x",
      `${"y".repeat(459)}`,
      null,
    ];
    expect(await errors()).toEqual(cleaned);

    const run = vi.fn(query);
    await cleanSavedErrors(run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(await errors()).toEqual(cleaned);
  });

  it("doesn't throw when it fails, and tries again the next time", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await save("Refused ana@example.com");
    await cleanSavedErrors((text, params) =>
      text.startsWith("update")
        ? Promise.reject(new Error("down"))
        : query(text, params),
    );
    expect(log).toHaveBeenCalled();
    expect(await errors()).toEqual(["Refused ana@example.com"]);

    await cleanSavedErrors(query);
    expect(await errors()).toEqual(["Refused [email]"]);
  });
});

describe("traceSummary", () => {
  const trace = { ...chat, model: "claude-haiku-5-5" };

  it("adds up the calls, by person and by prompt version", async () => {
    const tokens = { input: 100, output: 10, cacheRead: 40 };
    await recordTrace({ ...trace, ms: 100, dollars: 0.01, tokens });
    await recordTrace({ ...trace, ms: 300, dollars: 0.02, tokens });
    await recordTrace({
      person: "api",
      name: "intake",
      prompt: "i@1",
      model: "claude-haiku-5-5",
      ms: 500,
      dollars: 0.05,
      tokens,
    });
    // Neither is timed: one failed, the other was stopped.
    await recordTrace({ ...trace, ms: 9_000, error: new Error("overloaded") });
    await recordTrace({ ...trace, ms: 9_000, stopped: true });

    const summary = await traceSummary(24);

    expect(summary).toMatchObject({ calls: 5, errors: 1, cached: 120 });
    expect(summary.dollars).toBeCloseTo(0.08, 10);
    expect(summary.p50).toBe(300);
    expect(summary.p95).toBeCloseTo(480, 6);
    expect(summary.people).toEqual([
      { person: "api", calls: 1, dollars: 0.05 },
      { person: "ada@example.com", calls: 4, dollars: 0.03 },
    ]);
    expect(summary.prompts).toEqual([
      { prompt: "i@1", calls: 1, dollars: 0.05, p50: 500 },
      { prompt: "p@1", calls: 4, dollars: 0.03, p50: 200 },
    ]);
    expect(summary.latest.map(({ ms, ok }) => [ms, ok])).toEqual([
      [9_000, true],
      [9_000, false],
      [500, true],
      [300, true],
      [100, true],
    ]);
  });

  it("leaves out older calls, lists only the 20 newest, and is empty without any", async () => {
    expect(await traceSummary(24)).toEqual({
      calls: 0,
      errors: 0,
      dollars: 0,
      cached: 0,
      p50: null,
      p95: null,
      people: [],
      prompts: [],
      latest: [],
    });

    await recordTrace({ ...trace, ms: 1 });
    await query("update traces set created_at = now() - interval '25 hours'");
    for (let ms = 2; ms <= 22; ms++) await recordTrace({ ...trace, ms });

    const summary = await traceSummary(24);
    expect(summary.calls).toBe(21);
    expect(summary.latest).toHaveLength(20);
    expect(summary.latest[0].ms).toBe(22);
  });
});

describe("traceTotals", () => {
  const trace = { ...chat, model: "claude-haiku-5-5", ms: 1 };

  it("counts the last hour's calls and failures and the last 24 hours' dollars", async () => {
    await recordTrace({ ...trace, dollars: 0.5 });
    await recordTrace({ ...trace, error: new Error("overloaded") });
    await recordTrace({ ...trace, stopped: true });
    await recordTrace({ ...trace, dollars: 1, error: new Error("late") });
    await query(
      "update traces set created_at = now() - interval '2 hours' where dollars = 1",
    );
    await recordTrace({ ...trace, dollars: 7 });
    await query(
      "update traces set created_at = now() - interval '25 hours' where dollars = 7",
    );

    const totals = await traceTotals();

    expect(totals).toMatchObject({ calls: 3, errors: 1 });
    expect(totals.dollars).toBeCloseTo(1.5, 10);
    expect((await traceSummary(24)).dollars).toBeCloseTo(totals.dollars, 10);
  });
});

describe("spend", () => {
  it("adds up one model's calls under the person and names since a moment", async () => {
    await asOwner("truncate traces");
    const add = (values: Record<string, unknown>, ago = "0 seconds") => {
      const row = {
        person: "routes",
        name: "classify",
        model: "claude-haiku-5-5",
        dollars: 1,
        ms: 100,
        ok: true,
        ...values,
      };
      return query(
        `insert into traces (person, name, prompt, model, dollars, ms, ok, stopped, created_at)
         values ($1, $2, 'p', $3, $4, $5, $6, false, now() - $7::interval)`,
        [...Object.values(row), ago],
      );
    };
    await add({});
    await add({ name: "extract", ms: 200 });
    // A failed call counts, but isn't timed.
    await add({ dollars: null, ms: 9_000, ok: false });
    // None of these is on the bill.
    await add({ name: "judge" });
    await add({ person: "eval" });
    await add({ model: "claude-sonnet-5-5" });
    await add({}, "1 hour");

    const context = {
      person: "routes",
      names: ["classify", "extract"],
      model: "claude-haiku-5-5",
    };
    const minuteAgo = new Date(Date.now() - 60_000);
    expect(await spend(context, minuteAgo)).toEqual({
      calls: 3,
      dollars: 2,
      p95: 195,
      unpriced: 0,
      fallbacks: 0,
    });
    expect(await spend({ ...context, names: ["none"] }, minuteAgo)).toEqual({
      calls: 0,
      dollars: 0,
      p95: null,
      unpriced: 0,
      fallbacks: 0,
    });

    await add({ dollars: null });
    expect(await spend(context, minuteAgo)).toMatchObject({ unpriced: 1 });
    // Without names or a model, everything the person was charged.
    expect(await spend({ person: "routes" }, minuteAgo)).toMatchObject({
      calls: 6,
      dollars: 4,
    });
  });
});
