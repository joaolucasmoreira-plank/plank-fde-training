import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { anthropicModels, googleModels } from "./models";
import {
  allRoutes,
  canRun,
  defaultRoutes,
  modelFor,
  modelOf,
  tasks,
  withOverrides,
} from "./routing";

const settings = vi.hoisted(() => ({
  anthropicApiKey: undefined as string | undefined,
  geminiApiKey: undefined as string | undefined,
  routes: "judge=google/large",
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
  it("runs the first route of the table, or ROUTES's in its place", () => {
    expect(modelFor("chat").modelId).toBe("claude-haiku-5-5");
    expect(modelFor("generate").modelId).toBe("claude-sonnet-5-5");
    expect(modelFor("judge").modelId).toBe("gemini-3.8-flash");
  });
});

describe("withOverrides", () => {
  it.each(["", "  "])("changes nothing for %j", (overrides) => {
    expect(withOverrides(overrides)).toEqual(defaultRoutes);
  });

  it("replaces a task's first route and keeps the rest behind it", () => {
    expect(withOverrides("chat=anthropic/large, judge=google/large")).toEqual({
      ...defaultRoutes,
      chat: ["anthropic/large", "google/small"],
      judge: ["google/large", "google/small"],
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
