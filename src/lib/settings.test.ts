import { describe, expect, it } from "vitest";

import file from "../../content/defaults.json";

import { checkFile } from "./check-file";
import { defaults, resolve, Settings } from "./settings";

const none = { routes: "" };

describe("resolve", () => {
  it("is the defaults when nothing changes them", () => {
    expect(resolve(defaults, {}, none)).toEqual(file);
    expect(resolve(defaults, {}, { routes: "  " })).toEqual(file);
  });

  it("takes a customer's models for a task, and the defaults for the rest", () => {
    const settings = resolve(
      defaults,
      { routes: { chat: ["google/large"] } },
      none,
    );
    expect(settings).toEqual({
      ...file,
      routes: { ...file.routes, chat: ["google/large"] },
    });
  });

  it("takes each of a customer's ages on its own", () => {
    const { routes, webPages } = resolve(
      defaults,
      { webPages: { keptHours: 48 } },
      none,
    );
    expect(webPages).toEqual({ freshHours: 1, keptHours: 48 });
    expect(routes).toEqual(file.routes);
  });

  it("takes each of a customer's periods on its own", () => {
    const { retention } = resolve(
      defaults,
      { retention: { traceDays: 45 } },
      none,
    );
    expect(retention).toEqual({ ...file.retention, traceDays: 45 });
  });

  it("puts ROUTES's model ahead of the customer's, and of the defaults", () => {
    const { routes } = resolve(
      defaults,
      { routes: { chat: ["anthropic/small", "anthropic/large"] } },
      { routes: "chat=anthropic/large, judge=google/large" },
    );
    expect(routes).toEqual({
      ...file.routes,
      chat: ["anthropic/large", "anthropic/small"],
      judge: ["google/large", ...file.routes.judge],
    });
  });

  it("leaves the defaults as they were", () => {
    resolve(defaults, {}, { routes: "chat=google/large" });
    expect(defaults).toEqual(file);
  });

  it.each([
    "chat=anthropic/medium",
    "chat=mistral/small",
    "titles=google/small",
    "toString=google/small",
    "chat",
    "chat=google/small=x",
    "chat=google/small,",
  ])("refuses %j, listing the tasks and the routes", (routes) => {
    expect(() => resolve(defaults, {}, { routes })).toThrow(
      /^Invalid ROUTES pair ".*"\. Expected task=provider\/size, with a task from: chat, generate, research, summarize, extract, triage, read, judge; and a route from: anthropic\/small, anthropic\/large, google\/small, google\/large\.$/,
    );
  });

  it("refuses a task named twice", () => {
    const routes = "chat=google/small,chat=anthropic/small";
    expect(() => resolve(defaults, {}, { routes })).toThrow(
      "ROUTES names chat twice.",
    );
  });
});

describe("content/defaults.json", () => {
  const { chat, ...others } = file.routes;

  it.each([
    ["a task without models", { routes: others }, "routes.chat"],
    [
      "a task that doesn't exist",
      { routes: { ...file.routes, titles: chat } },
      "titles",
    ],
    [
      "a model that doesn't exist",
      { routes: { ...file.routes, chat: ["mistral/small"] } },
      "routes.chat.0",
    ],
    [
      "pages fresh for longer than they're kept",
      { webPages: { freshHours: 2, keptHours: 1 } },
      "webPages: A page can't be fresh for longer than it's kept",
    ],
    ["an unknown setting", { theme: "dark" }, "theme"],
  ])("refuses %s", (_, change, problem) => {
    const load = () =>
      checkFile(Settings, { ...file, ...change }, "content/defaults.json");
    expect(load).toThrow("content/defaults.json is wrong.");
    expect(load).toThrow(problem);
  });
});
