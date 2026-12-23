import { readFile } from "node:fs/promises";

import { APICallError, generateText, streamText } from "ai";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { anthropicModels, googleModels } from "./models";
import {
  allRoutes,
  canRun,
  chain,
  defaultRoutes,
  modelFor,
  modelOf,
  outageOf,
  tasks,
  withOverrides,
} from "./routing";

const settings = vi.hoisted(() => ({
  anthropicApiKey: undefined as string | undefined,
  geminiApiKey: undefined as string | undefined,
  routes: "judge=google/large",
  outage: "",
}));
vi.mock("./config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./config")>();
  return {
    config: new Proxy(actual.config, {
      get: (target, key) =>
        key in settings
          ? settings[key as keyof typeof settings]
          : target[key as keyof typeof target],
    }),
  };
});

beforeEach(() => {
  settings.anthropicApiKey = "sk-ant-api03-test";
  settings.geminiApiKey = "gemini-test";
  settings.outage = "";
});

describe("modelOf", () => {
  it("knows 4 routes, each a listed model of its provider with a price", () => {
    const lists = { anthropic: anthropicModels, google: googleModels };

    expect(allRoutes).toEqual([
      "anthropic/small",
      "anthropic/large",
      "google/small",
      "google/large",
    ]);
    for (const route of allRoutes) {
      const provider = route.split("/")[0] as keyof typeof lists;
      const model = modelOf(route);
      const listed = lists[provider].find(({ id }) => id === model.modelId);
      expect(model.provider).toContain(provider);
      expect(listed?.price.input).toBeGreaterThan(0);
      expect(listed?.price.output).toBeGreaterThan(0);
    }
  });

  it("resolves every route in the table", () => {
    for (const task of tasks) {
      for (const route of defaultRoutes[task]) {
        expect(allRoutes).toContain(route);
      }
    }
  });

  it.each([
    ["google/small", "gemini-3.5-flash-lite", "minimal"],
    ["google/large", "gemini-3.8-flash", "low"],
  ] as const)(
    "asks %s to think the least it can",
    async (route, id, thinkingLevel) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json({ error: { message: "stop here" } }, { status: 400 }),
      );
      vi.stubGlobal("fetch", fetch);
      try {
        await generateText({
          model: modelOf(route),
          prompt: "Hello",
          maxRetries: 0,
        }).catch(() => {});
      } finally {
        vi.unstubAllGlobals();
      }

      expect(fetch).toHaveBeenCalledOnce();
      const [url, init] = fetch.mock.calls[0];
      expect(String(url)).toContain(
        `generativelanguage.googleapis.com/v1beta/models/${id}:`,
      );
      expect(JSON.parse(String(init?.body))).toMatchObject({
        generationConfig: { thinkingConfig: { thinkingLevel } },
      });
    },
  );
});

describe("aiModel", () => {
  it("refuses a key that is another provider's, without showing it", () => {
    settings.geminiApiKey = "sk-ant-api03-test";
    expect(() => modelOf("google/small")).toThrow(
      /^GEMINI_API_KEY doesn't look like a key for google\.$/,
    );
    settings.anthropicApiKey = "gemini-test";
    expect(() => modelOf("anthropic/small")).toThrow(
      /^ANTHROPIC_API_KEY doesn't look like a key for anthropic\.$/,
    );
  });
});

describe("modelFor", () => {
  it("judges the chat's answers on another model than the chat's", () => {
    expect(defaultRoutes.judge[0]).toBe("anthropic/large");
    expect(defaultRoutes.chat[0]).toBe("anthropic/small");
  });

  it("runs the first route of the table, or ROUTES's in its place", () => {
    expect(modelFor("chat").modelId).toBe("claude-haiku-5-5");
    expect(modelFor("generate").modelId).toBe("claude-sonnet-5-5");
    expect(modelFor("judge").modelId).toBe("gemini-3.8-flash");
  });
});

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

const failure = (statusCode?: number) =>
  new APICallError({
    message: `failed with ${statusCode}`,
    url: "https://api.example/",
    requestBodyValues: {},
    statusCode,
    // As the AI SDK marks a connection that failed.
    ...(statusCode === undefined && { isRetryable: true }),
  });

/** A model that throws `error` on every call. */
const broken = (error: unknown) => {
  const fail = async () => {
    throw error;
  };
  return new MockLanguageModelV4({ doGenerate: fail, doStream: fail });
};

/** A model that says `text`, or refuses with it. */
const answering = (
  text: string,
  unified: "stop" | "content-filter" = "stop",
) => {
  const finishReason = { unified, raw: undefined };
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text }],
      finishReason,
      usage,
      warnings: [],
    },
    doStream: {
      stream: simulateReadableStream({
        chunks: [
          { type: "text-start", id: "1" },
          { type: "text-delta", id: "1", delta: text },
          { type: "text-end", id: "1" },
          { type: "finish", finishReason, usage },
        ],
      }),
    },
  });
};

describe("chain", () => {
  const ask = (...models: Parameters<typeof chain>[0]) =>
    generateText({ model: chain(models), prompt: "Hello", maxRetries: 0 });
  const stream = (...models: Parameters<typeof chain>[0]) =>
    streamText({
      model: chain(models),
      prompt: "Hello",
      maxRetries: 0,
      onError: () => {},
    });

  it.each([503, 529, 429, 408, undefined])(
    "moves on to the next model after a %s, with the same request",
    async (status) => {
      const first = broken(failure(status));
      const second = answering("Hi");

      expect((await ask(first, second)).text).toBe("Hi");
      expect(await stream(first, second).text).toBe("Hi");
      expect(second.doGenerateCalls[0]).toEqual(first.doGenerateCalls[0]);
      expect(second.doStreamCalls).toHaveLength(1);
    },
  );

  it.each([
    ["a 400", failure(400)],
    ["a 401", failure(401)],
    ["the person stopping it", new DOMException("Stopped", "AbortError")],
    ["a time limit", new DOMException("Too slow", "TimeoutError")],
  ])("doesn't move on after %s", async (_name, error) => {
    const second = answering("Hi");

    await expect(ask(broken(error), second)).rejects.toBe(error);
    await stream(broken(error), second).consumeStream();
    expect(second.doGenerateCalls).toHaveLength(0);
    expect(second.doStreamCalls).toHaveLength(0);
  });

  it("takes a refusal as the answer", async () => {
    const second = answering("Hi");

    const answer = await ask(answering("", "content-filter"), second);

    expect(answer.finishReason).toBe("content-filter");
    expect(second.doGenerateCalls).toHaveLength(0);
  });

  it("doesn't move on once a stream has started", async () => {
    const first = new MockLanguageModelV4({
      doStream: {
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "1" },
            { type: "text-delta", id: "1", delta: "Hel" },
            { type: "error", error: failure(503) },
          ],
        }),
      },
    });
    const second = answering("Hi");
    let text = "";
    let failed: unknown;

    for await (const part of stream(first, second).stream) {
      if (part.type === "text-delta") text += part.text;
      if (part.type === "error") failed = part.error;
    }

    expect(text).toBe("Hel");
    expect(failed).toMatchObject({ statusCode: 503 });
    expect(second.doStreamCalls).toHaveLength(0);
  });

  it("goes through every model, then throws the last one's error", async () => {
    const last = failure(503);

    expect(
      (await ask(broken(failure(503)), broken(failure(429)), answering("Hi")))
        .text,
    ).toBe("Hi");
    await expect(
      ask(broken(failure(503)), broken(failure(429)), broken(last)),
    ).rejects.toBe(last);
  });
});

describe("chain, when a fallback fails for good", () => {
  it("throws the first model's error, so the AI SDK retries", async () => {
    const first = failure(529);
    const call = (...models: Parameters<typeof chain>[0]) =>
      generateText({ model: chain(models), prompt: "Hello", maxRetries: 0 });

    await expect(
      call(broken(first), broken(failure(400)), answering("Hi")),
    ).rejects.toBe(first);
  });

  it("throws a stop as it is", async () => {
    const stop = new DOMException("Stopped", "AbortError");

    await expect(
      generateText({
        model: chain([broken(failure(503)), broken(stop)]),
        prompt: "Hello",
        maxRetries: 0,
      }),
    ).rejects.toBe(stop);
  });
});

describe("outageOf", () => {
  it.each([
    ["", []],
    ["claude-haiku-5-5", ["claude-haiku-5-5"]],
    [
      "anthropic, gemini-3.8-flash",
      ["claude-haiku-5-5", "claude-sonnet-5-5", "gemini-3.8-flash"],
    ],
  ])("reads %j", (names, ids) => {
    expect([...outageOf(names)]).toEqual(ids);
  });

  it.each(["openai", "claude-haiku", "anthropic,", "toString"])(
    "refuses %j, listing the providers and the models",
    (names) => {
      expect(() => outageOf(names)).toThrow(
        /^Invalid OUTAGE name ".*"\. Expected a provider: anthropic, google; or a model: claude-haiku-5-5, claude-sonnet-5-5, gemini-3\.5-flash-lite, gemini-3\.8-flash\.$/,
      );
    },
  );
});

describe("an outage", () => {
  /** Asks the chat task's model with OUTAGE set, noting each request made. */
  async function ask(outage: string) {
    settings.outage = outage;
    vi.resetModules();
    const { modelFor } = await import("./routing");
    const { query } = await import("./db");
    const { withTrace } = await import("./tracing");
    await query("truncate traces");
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: unknown) => {
      urls.push(String(url));
      return Response.json(
        { error: { message: "stop here" } },
        { status: 400 },
      );
    });
    try {
      await withTrace({ tenant: "test", name: "chat", prompt: "p@1" }, () =>
        generateText({ model: modelFor("chat"), prompt: "Hi", maxRetries: 0 }),
      ).catch(() => {});
    } finally {
      vi.unstubAllGlobals();
    }
    const traces = await query<{
      model: string;
      error: string;
      fallback: boolean;
    }>("select model, error, fallback from traces order by seq");
    return { urls, traces };
  }

  it("fails the model with no request, saves why, and asks the next", async () => {
    const { urls, traces } = await ask("claude-haiku-5-5");

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("api.anthropic.com");
    expect(traces).toMatchObject([
      {
        model: "claude-haiku-5-5",
        error: "Simulated outage of claude-haiku-5-5",
        fallback: false,
      },
      { model: "claude-sonnet-5-5", fallback: true },
    ]);
  });

  it("of a provider leaves the other one's model", async () => {
    const { urls } = await ask("anthropic");

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("gemini-3.5-flash-lite");
  });

  const google = {
    candidates: [
      { content: { parts: [{ text: "Hi" }] }, finishReason: "STOP" },
    ],
  };
  const claude = (model?: string) => ({
    type: "message",
    id: "msg_1",
    role: "assistant",
    model,
    content: [{ type: "text", text: "Hi" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 5 },
  });

  it.each([
    ["anthropic", google, "gemini-3.5-flash-lite"],
    ["claude-haiku-5-5", claude(), "claude-sonnet-5-5"],
    ["claude-haiku-5-5", claude("some-alias"), "claude-sonnet-5-5"],
  ])(
    "of %s names the model that answered, whatever its answer says",
    async (outage, answer, id) => {
      settings.outage = outage;
      vi.resetModules();
      const { modelFor } = await import("./routing");
      vi.stubGlobal("fetch", async () => Response.json(answer));
      try {
        const { response } = await generateText({
          model: modelFor("read"),
          prompt: "Hi",
          maxRetries: 0,
        });
        expect(response.modelId).toBe(id);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("leaves out a fallback whose key is missing or another provider's", async () => {
    for (const key of [undefined, "sk-ant-api03-test"]) {
      settings.geminiApiKey = key;
      expect((await ask("anthropic")).urls).toEqual([]);
    }
  });
});

describe("withOverrides", () => {
  it.each(["", "  "])("changes nothing for %j", (overrides) => {
    expect(withOverrides(overrides)).toEqual(defaultRoutes);
  });

  it("puts a task's route first and keeps the others behind it, once each", () => {
    expect(withOverrides("chat=anthropic/large, judge=google/large")).toEqual({
      ...defaultRoutes,
      chat: ["anthropic/large", "anthropic/small", "google/small"],
      judge: [
        "google/large",
        "anthropic/large",
        "anthropic/small",
        "google/small",
      ],
    });
  });

  it.each([
    "chat=anthropic/medium",
    "chat=mistral/small",
    "titles=google/small",
    "toString=google/small",
    "chat",
    "chat=google/small=x",
    "chat=google/small,",
  ])("refuses %j, listing the tasks and the routes", (overrides) => {
    expect(() => withOverrides(overrides)).toThrow(
      /^Invalid ROUTES pair ".*"\. Expected task=provider\/size, with a task from: chat, generate, research, summarize, extract, triage, read, judge; and a route from: anthropic\/small, anthropic\/large, google\/small, google\/large\.$/,
    );
  });

  it("refuses a task named twice", () => {
    expect(() =>
      withOverrides("chat=google/small,chat=anthropic/small"),
    ).toThrow("ROUTES names chat twice.");
  });
});

describe("canRun", () => {
  it.each([undefined, "", ' "sk-ant-test"', "sk-test"])(
    "needs an Anthropic key for a task on Anthropic, not %j",
    (key) => {
      settings.anthropicApiKey = key;

      expect(canRun("chat")).toBe(false);
      expect(canRun("judge")).toBe(true);
    },
  );

  it("needs the Gemini key for a task ROUTES sends there, and every task's key", () => {
    settings.geminiApiKey = "sk-ant-api03-test";
    expect(canRun("judge")).toBe(false);
    settings.geminiApiKey = undefined;

    expect(canRun("judge")).toBe(false);
    expect(canRun("chat")).toBe(true);
    expect(canRun("chat", "judge")).toBe(false);
  });
});

describe("docs/routing.md", () => {
  it("has a row for each task, with its routes in order", async () => {
    const doc = await readFile("docs/routing.md", "utf8");
    const rows = [...doc.matchAll(/^\| `(\w+)` .*$/gm)].map(([row, task]) => [
      task,
      [...row.matchAll(/`(\w+\/\w+)`/g)].map(([, route]) => route),
    ]);

    expect(Object.fromEntries(rows)).toEqual(defaultRoutes);
  });
});
