import "server-only";

// Which model does each kind of work. A call names its task, and this table
// picks the provider and the size, so moving a task to another model is one
// change here, or one ROUTES pair with no deploy of code. cli/ runs this file
// in Node, outside Next.js, so it imports relative paths only.

import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { defaultSettingsMiddleware, wrapLanguageModel } from "ai";

import { config } from "./config.ts";
import { anthropicModels, openaiModels, type Model } from "./models.ts";
import { traced } from "./tracing.ts";

type Size = "small" | "large";

const models = {
  anthropic: { small: anthropicModels[0], large: anthropicModels[1] },
  openai: { small: openaiModels[0], large: openaiModels[1] },
} as const satisfies Record<string, Record<Size, Model>>;

export type ProviderName = keyof typeof models;

/** A provider and a size, such as `anthropic/small`. */
export type Route = `${ProviderName}/${Size}`;

const providerNames = Object.keys(models) as ProviderName[];

export const allRoutes = providerNames.flatMap((provider) =>
  (Object.keys(models[provider]) as Size[]).map(
    (size): Route => `${provider}/${size}`,
  ),
);

/** Each task's routes, in order. Only the first is used for now. */
type Table<Task extends string> = Record<Task, readonly [Route, ...Route[]]>;

export const defaultRoutes = {
  // The web chat's replies.
  chat: ["anthropic/small", "openai/small"],
  // Dashboards and other generated pages.
  generate: ["anthropic/large", "openai/large"],
  // The research analyst, which decides and writes.
  research: ["anthropic/large", "openai/large"],
  // A long conversation's middle.
  summarize: ["anthropic/small", "openai/small"],
  // A document's record, and the facts to remember from an exchange.
  extract: ["anthropic/small", "openai/small"],
  // Intake, the voice line, and telling a document's kind.
  triage: ["anthropic/small", "openai/small"],
  // The research specialists, web pages, screenshots and recordings.
  read: ["anthropic/small", "openai/small"],
  // Scoring answers in `pnpm eval`.
  judge: ["anthropic/small", "openai/small"],
} as const satisfies Table<string>;

export type Task = keyof typeof defaultRoutes;

export const tasks = Object.keys(defaultRoutes) as Task[];

/**
 * The table with `overrides`, ROUTES's comma-separated `task=provider/size`
 * pairs, each in place of its task's first route. A pair that names no task
 * or no route, or a task named twice, throws rather than run on a default.
 */
export function withOverrides(overrides: string): Table<Task> {
  const table: Table<Task> = { ...defaultRoutes };
  if (overrides.trim() === "") return table;
  const named = new Set<Task>();
  for (const pair of overrides.split(",")) {
    const [name, value, ...rest] = pair.trim().split("=");
    const task = tasks.find((known) => known === name);
    const route = allRoutes.find((known) => known === value);
    if (!task || !route || rest.length > 0) {
      throw new Error(
        `Invalid ROUTES pair "${pair.trim()}". Expected task=provider/size, with a task from: ${tasks.join(", ")}; and a route from: ${allRoutes.join(", ")}.`,
      );
    }
    if (named.has(task)) throw new Error(`ROUTES names ${task} twice.`);
    named.add(task);
    const [, ...behind] = defaultRoutes[task];
    table[task] = [route, ...behind];
  }
  return table;
}

// Checked as this module loads, so a bad pair fails the first request that
// needs a model, and `next build`.
const routes = withOverrides(config.routes);

const split = (route: Route) => route.split("/") as [ProviderName, Size];

/** A provider's model through the AI SDK, with each call saved as a trace. */
export function aiModel(provider: ProviderName, id: string) {
  if (provider === "anthropic") {
    return traced(createAnthropic({ apiKey: config.anthropicApiKey })(id));
  }
  return traced(
    wrapLanguageModel({
      model: createOpenAI({ apiKey: config.openaiApiKey })(id),
      middleware: defaultSettingsMiddleware({
        settings: {
          providerOptions: {
            openai: {
              // OpenAI keeps every response unless it's told not to.
              store: false,
              // Thinking counts against a call's output limit, as low as 300
              // tokens here, so it's the least each model takes.
              reasoningEffort: id === models.openai.small.id ? "none" : "low",
            },
          },
        },
      }),
    }),
  );
}

/** The model a route names. */
export function modelOf(route: Route) {
  const [provider, size] = split(route);
  return aiModel(provider, models[provider][size].id);
}

/** The model that does a task: its first route's. */
export function modelFor(task: Task) {
  return modelOf(routes[task][0]);
}

/** Whether every one of these tasks has a key that looks like its provider's. */
export function canRun(...named: Task[]): boolean {
  return named.every((task) => {
    const [provider] = split(routes[task][0]);
    return provider === "anthropic"
      ? config.anthropicApiKey?.startsWith("sk-ant-")
      : // Not Anthropic's, pasted in the wrong place and sent to OpenAI.
        /^sk-(?!ant-)/.test(config.openaiApiKey ?? "");
  });
}
