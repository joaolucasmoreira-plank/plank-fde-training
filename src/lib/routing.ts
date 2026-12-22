import "server-only";

// Which model does each kind of work. A call names its task, and this table
// picks the provider and the size, so moving a task to another model is one
// change here, or one ROUTES pair with no deploy of code. cli/ runs this file
// in Node, outside Next.js, so it imports relative paths only.

import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { defaultSettingsMiddleware, wrapLanguageModel } from "ai";

import { config } from "./config.ts";
import { anthropicModels, googleModels, type Model } from "./models.ts";
import { traced } from "./tracing.ts";

type Size = "small" | "large";

const models = {
  anthropic: { small: anthropicModels[0], large: anthropicModels[1] },
  google: { small: googleModels[0], large: googleModels[1] },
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
  chat: ["anthropic/small", "google/small"],
  // Dashboards and other generated pages.
  generate: ["anthropic/large", "google/large"],
  // The research analyst, which decides and writes.
  research: ["anthropic/large", "google/large"],
  // A long conversation's middle.
  summarize: ["anthropic/small", "google/small"],
  // A document's record, and the facts to remember from an exchange.
  extract: ["anthropic/small", "google/small"],
  // Intake, the voice line, and telling a document's kind.
  triage: ["anthropic/small", "google/small"],
  // The research specialists, web pages, screenshots and recordings.
  read: ["anthropic/small", "google/small"],
  // Scoring answers in `pnpm eval`.
  judge: ["anthropic/small", "google/small"],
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

const keys = {
  anthropic: { name: "ANTHROPIC_API_KEY", looksRight: /^sk-ant-/ },
  // Google documents no format, so this only refuses another provider's key.
  google: { name: "GEMINI_API_KEY", looksRight: /^(?!sk-)\S+$/ },
} as const satisfies Record<ProviderName, { name: string; looksRight: RegExp }>;

const keyOf = (provider: ProviderName) =>
  provider === "anthropic" ? config.anthropicApiKey : config.geminiApiKey;

/**
 * A provider's model through the AI SDK, with each call saved as a trace. A
 * key that isn't the provider's throws, so it's never sent to the wrong one.
 */
export function aiModel(provider: ProviderName, id: string) {
  const apiKey = keyOf(provider);
  const { name, looksRight } = keys[provider];
  if (apiKey && !looksRight.test(apiKey)) {
    throw new Error(`${name} doesn't look like a key for ${provider}.`);
  }
  if (provider === "anthropic") {
    return traced(createAnthropic({ apiKey })(id));
  }
  return traced(
    wrapLanguageModel({
      model: createGoogle({ apiKey })(id),
      middleware: defaultSettingsMiddleware({
        settings: {
          providerOptions: {
            google: {
              // Thinking counts against a call's output limit, as low as 300
              // tokens here, so it's the least each model takes.
              thinkingConfig: {
                thinkingLevel:
                  id === models.google.small.id ? "minimal" : "low",
              },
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
    return keys[provider].looksRight.test(keyOf(provider) ?? "");
  });
}
