import "server-only";

// Which model does each kind of work. A call names its task, and this table
// picks the provider and the size, so moving a task to another model is one
// change here, or one ROUTES pair with no deploy of code. A call its model
// can't answer for now goes to the task's next one. cli/ runs this file in
// Node, outside Next.js, so it imports relative paths only.

import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import {
  APICallError,
  defaultSettingsMiddleware,
  wrapLanguageModel,
  type LanguageModelMiddleware,
} from "ai";

import { config } from "./config.ts";
import { anthropicModels, googleModels, type Model } from "./models.ts";
import { traced, withTrace } from "./tracing.ts";

type Size = "small" | "large";

const models = {
  anthropic: { small: anthropicModels[0], large: anthropicModels[1] },
  google: { small: googleModels[0], large: googleModels[1] },
} as const satisfies Record<string, Record<Size, Model>>;

export type ProviderName = keyof typeof models;

/** A provider and a size, such as `anthropic/small`. */
export type Route = `${ProviderName}/${Size}`;

export const providerNames = Object.keys(models) as ProviderName[];

export const allRoutes = providerNames.flatMap((provider) =>
  (Object.keys(models[provider]) as Size[]).map(
    (size): Route => `${provider}/${size}`,
  ),
);

/** Each task's routes, in the order a call tries them. */
type Table<Task extends string> = Record<Task, readonly [Route, ...Route[]]>;

// Claude's other size before Google, whose free tier may use what it's sent.
const small = ["anthropic/small", "anthropic/large", "google/small"] as const;
const large = ["anthropic/large", "anthropic/small", "google/large"] as const;

export const defaultRoutes = {
  // The web chat's replies.
  chat: small,
  // Dashboards and other generated pages.
  generate: large,
  // The research analyst, which decides and writes.
  research: large,
  // A long conversation's middle.
  summarize: small,
  // A document's record, and the facts to remember from an exchange.
  extract: small,
  // Intake, the voice line, and telling a document's kind.
  triage: small,
  // The research specialists, web pages, screenshots and recordings.
  read: small,
  // Scoring the chat's answers in `pnpm eval`, so not on the chat's own model.
  judge: ["anthropic/large", "anthropic/small", "google/small"],
} as const satisfies Table<string>;

export type Task = keyof typeof defaultRoutes;

export const tasks = Object.keys(defaultRoutes) as Task[];

/**
 * The table with `overrides`, ROUTES's comma-separated `task=provider/size`
 * pairs, each put ahead of its task's other routes. A pair that names no task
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
    table[task] = [
      route,
      ...defaultRoutes[task].filter((other) => other !== route),
    ];
  }
  return table;
}

// Checked as this module loads, so a bad pair fails the first request that
// needs a model, and `next build`.
export const routes = withOverrides(config.routes);

/**
 * The ids of the models OUTAGE takes down: comma-separated providers and
 * model ids. A name that is neither throws.
 */
export function outageOf(names: string): ReadonlySet<string> {
  const down = new Set<string>();
  if (names.trim() === "") return down;
  const all = providerNames.flatMap((provider) =>
    Object.values(models[provider]).map(({ id }) => ({ provider, id })),
  );
  for (const name of names.split(",").map((part) => part.trim())) {
    const hit = all.filter(({ provider, id }) => [provider, id].includes(name));
    if (hit.length === 0) {
      throw new Error(
        `Invalid OUTAGE name "${name}". Expected a provider: ${providerNames.join(", ")}; or a model: ${all.map(({ id }) => id).join(", ")}.`,
      );
    }
    for (const { id } of hit) down.add(id);
  }
  return down;
}

const down = outageOf(config.outage);

const split = (route: Route) => route.split("/") as [ProviderName, Size];

const keys = {
  anthropic: { name: "ANTHROPIC_API_KEY", looksRight: /^sk-ant-/ },
  // Google documents no format, so this only refuses another provider's key.
  google: { name: "GEMINI_API_KEY", looksRight: /^(?!sk-)\S+$/ },
} as const satisfies Record<ProviderName, { name: string; looksRight: RegExp }>;

const keyLooksRight = (provider: ProviderName) =>
  keys[provider].looksRight.test(keyOf(provider) ?? "");

const keyOf = (provider: ProviderName) =>
  provider === "anthropic" ? config.anthropicApiKey : config.geminiApiKey;

/** Whether a provider has a key at all; `modelOf` refuses another provider's. */
export const hasKey = (provider: ProviderName) => Boolean(keyOf(provider));

/**
 * Names the model in each answer, which prices the call: Google's answers
 * name none, and the AI SDK would put the chain's first model there.
 */
const named: LanguageModelMiddleware = {
  specificationVersion: "v4",
  wrapGenerate: async ({ doGenerate, model: { modelId } }) => {
    const answer = await doGenerate();
    return { ...answer, response: { ...answer.response, modelId } };
  },
};

/**
 * A provider's model through the AI SDK, with each call saved as a trace. A
 * key that isn't the provider's throws, so it's never sent to the wrong one.
 */
export function aiModel(provider: ProviderName, id: string) {
  const apiKey = keyOf(provider);
  if (apiKey && !keyLooksRight(provider)) {
    throw new Error(
      `${keys[provider].name} doesn't look like a key for ${provider}.`,
    );
  }
  if (down.has(id)) return traced(failing(id));
  if (provider === "anthropic") {
    return traced(
      wrapLanguageModel({
        model: createAnthropic({ apiKey })(id),
        middleware: named,
      }),
    );
  }
  return traced(
    wrapLanguageModel({
      model: createGoogle({ apiKey })(id),
      middleware: [
        defaultSettingsMiddleware({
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
        named,
      ],
    }),
  );
}

/** A model that is down: every call fails as a provider's 503 would, with no request made. */
function failing(id: string): ChainModel {
  const fail = async () => {
    throw new APICallError({
      message: `Simulated outage of ${id}`,
      url: "",
      requestBodyValues: {},
      statusCode: 503,
    });
  };
  return {
    specificationVersion: "v4",
    provider: "outage",
    modelId: id,
    supportedUrls: {},
    doGenerate: fail,
    doStream: fail,
  };
}

type ChainModel = ReturnType<typeof traced>;

/** Whether another model may answer where this one failed: an outage or a rate limit, never a refusal or a bad request. */
const isTransient = (error: unknown) =>
  APICallError.isInstance(error) && error.isRetryable;

/** Runs `call`, or `next` when it fails for now. When `next` then fails for good, such as on a bad key, the first error stands, so the AI SDK still retries. */
async function orNext<T>(
  call: () => PromiseLike<T>,
  next: () => PromiseLike<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!isTransient(error)) throw error;
    try {
      return await next();
    } catch (later) {
      throw APICallError.isInstance(later) && !later.isRetryable
        ? error
        : later;
    }
  }
}

/** Marks the traces of the calls `call` makes: a model answering for one that was down. */
const fallback = <T>(call: () => T): T => withTrace({ fallback: true }, call);

/**
 * The first model, with each call it can't answer for now going to the next,
 * and so on. A stream moves on only while it hasn't started. When all fail,
 * the AI SDK's retries try them all again.
 */
export function chain(
  models: readonly [ChainModel, ...ChainModel[]],
): ChainModel {
  return models.reduceRight((next, model) =>
    wrapLanguageModel({
      model,
      middleware: {
        specificationVersion: "v4",
        wrapGenerate: ({ doGenerate, params }) =>
          orNext(doGenerate, () => fallback(() => next.doGenerate(params))),
        wrapStream: ({ doStream, params }) =>
          orNext(doStream, () => fallback(() => next.doStream(params))),
      },
    }),
  );
}

/** The model a route names. */
export function modelOf(route: Route) {
  const [provider, size] = split(route);
  return aiModel(provider, models[provider][size].id);
}

/**
 * The model that does a task: its first route's, then the others in order. A
 * route whose key is missing or another provider's is left out, except the
 * first, whose missing key is a mistake to show.
 */
export function modelFor(task: Task) {
  const [first, ...rest] = routes[task];
  const ready = rest.filter((route) => keyLooksRight(split(route)[0]));
  return chain([modelOf(first), ...ready.map(modelOf)]);
}

/** Whether each of these tasks' first model has a key that looks like its provider's. */
export function canRun(...named: Task[]): boolean {
  return named.every((task) => keyLooksRight(split(routes[task][0])[0]));
}
