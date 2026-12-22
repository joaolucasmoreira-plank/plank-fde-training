import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { anthropicModels, openaiModels } from "./models";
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
  openaiApiKey: undefined as string | undefined,
  routes: "judge=openai/large",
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
  settings.openaiApiKey = "sk-test";
});

describe("modelOf", () => {
  it("knows 4 routes, each a listed model of its provider with a price", () => {
    const lists = { anthropic: anthropicModels, openai: openaiModels };

    expect(allRoutes).toEqual([
      "anthropic/small",
      "anthropic/large",
      "openai/small",
      "openai/large",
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
    ["openai/small", "gpt-6-luna", "none"],
    ["openai/large", "gpt-6.2-sol", "low"],
  ] as const)(
    "asks %s not to store a call, and to think the least it can",
    async (route, id, effort) => {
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
      expect(String(url)).toContain("api.openai.com");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: id,
        store: false,
        reasoning: { effort },
      });
    },
  );
});

describe("modelFor", () => {
  it("runs the first route of the table, or ROUTES's in its place", () => {
    expect(modelFor("chat").modelId).toBe("claude-haiku-5-5");
    expect(modelFor("generate").modelId).toBe("claude-sonnet-5-5");
    expect(modelFor("judge").modelId).toBe("gpt-6.2-sol");
  });
});

describe("withOverrides", () => {
  it.each(["", "  "])("changes nothing for %j", (overrides) => {
    expect(withOverrides(overrides)).toEqual(defaultRoutes);
  });

  it("replaces a task's first route and keeps the rest behind it", () => {
    expect(withOverrides("chat=anthropic/large, judge=openai/large")).toEqual({
      ...defaultRoutes,
      chat: ["anthropic/large", "openai/small"],
      judge: ["openai/large", "openai/small"],
    });
  });

  it.each([
    "chat=anthropic/medium",
    "chat=mistral/small",
    "titles=openai/small",
    "toString=openai/small",
    "chat",
    "chat=openai/small=x",
    "chat=openai/small,",
  ])("refuses %j, listing the tasks and the routes", (overrides) => {
    expect(() => withOverrides(overrides)).toThrow(
      /^Invalid ROUTES pair ".*"\. Expected task=provider\/size, with a task from: chat, generate, research, summarize, extract, triage, read, judge; and a route from: anthropic\/small, anthropic\/large, openai\/small, openai\/large\.$/,
    );
  });

  it("refuses a task named twice", () => {
    expect(() =>
      withOverrides("chat=openai/small,chat=anthropic/small"),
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

  it("needs the OpenAI key for a task ROUTES sends there, and every task's key", () => {
    settings.openaiApiKey = "sk-ant-api03-test";
    expect(canRun("judge")).toBe(false);
    settings.openaiApiKey = undefined;

    expect(canRun("judge")).toBe(false);
    expect(canRun("chat")).toBe(true);
    expect(canRun("chat", "judge")).toBe(false);
  });
});
