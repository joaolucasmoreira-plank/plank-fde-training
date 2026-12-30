import "server-only";

// Which model does each kind of work. A call names its task, and the settings
// (src/lib/settings.ts) pick the provider and the size, so moving a task to
// another model changes content/defaults.json, a customer's file or ROUTES,
// and no code. A call its model can't answer for now goes to the task's next. cli/ runs this file in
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
import { settings } from "./customer.ts";
import { anthropicModels, googleModels, type Model } from "./models.ts";
import type { Route, Task } from "./settings.ts";
import { traced, withTrace } from "./tracing.ts";

type Size = "small" | "large";

const models = {
  anthropic: { small: anthropicModels[0], large: anthropicModels[1] },
  google: { small: googleModels[0], large: googleModels[1] },
} as const satisfies Record<string, Record<Size, Model>>;

export type ProviderName = keyof typeof models;

export const providerNames = Object.keys(models) as ProviderName[];

const { routes } = settings;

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
