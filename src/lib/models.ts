// The models each provider serves, with their prices. cli/chat.ts runs this
// file in Node, outside Next.js.

/** A price in dollars per million tokens. */
export type Price = { input: number; output: number };

/** A model a provider serves, with its published price. */
export type Model = {
  id: string;
  price: Price;
  /** A higher price for every token of a reply whose prompt is over a number of input tokens. */
  longPrompt?: { over: number; price: Price };
  /** What reading a cached token costs, as a share of the input price. The full input price when left out. */
  cacheRead?: number;
};

/** What writing a token to the cache costs, as a share of the input price. */
const cacheWrite = 1.25;

/** Claude, the small model then the large one. The first is the terminal chat's default. */
export const anthropicModels = [
  {
    id: "claude-haiku-5-5",
    price: { input: 0.1, output: 0.5 },
    longPrompt: { over: 100_000, price: { input: 0.5, output: 2.5 } },
    cacheRead: 1 / 10,
  },
  {
    id: "claude-sonnet-5-5",
    price: { input: 2, output: 10 },
    cacheRead: 1 / 20,
  },
] as const satisfies readonly Model[];

/**
 * Google's models, the small one then the large one. Only routing.ts calls
 * them, on the free tier, so these are the paid prices, for comparing models
 * and not a bill. From aistudio.google.com/docs/pricing on 2026-12-22; the
 * large one's start on 2027-01-01, and are half that until then.
 */
export const googleModels = [
  {
    id: "gemini-3.5-flash-lite",
    price: { input: 0.3, output: 2.5 },
    cacheRead: 1 / 10,
  },
  {
    id: "gemini-3.8-flash",
    price: { input: 1.5, output: 7.5 },
    cacheRead: 1 / 10,
  },
] as const satisfies readonly Model[];

/** Open models run on this machine by Ollama, so their tokens cost nothing. */
export const qwenModels = [
  { id: "qwen3.5:9b", price: { input: 0, output: 0 } },
] as const satisfies readonly Model[];

/** The model with this id, from any provider's list, or undefined. */
export function findModel(id: string): Model | undefined {
  return [...anthropicModels, ...googleModels, ...qwenModels].find(
    (model) => model.id === id,
  );
}

/** One model call's tokens, and the model that answered it. */
export type Usage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
};

/**
 * Which model answered a call to `model`: the one its response names, since
 * a task's model hands a call it can't answer to the next. The one asked,
 * when the response names none we list.
 */
export function answeredBy(
  answer: { response?: { modelId?: string } },
  model: string | { modelId: string },
): string {
  const id = answer.response?.modelId;
  if (id !== undefined && findModel(id) !== undefined) return id;
  return typeof model === "string" ? model : model.modelId;
}

/** The tokens of a call to `model`, answered well or with an unfit object. */
export function usageOf(
  answer: {
    usage?: { inputTokens?: number; outputTokens?: number };
    response?: { modelId?: string };
  },
  model: string | { modelId: string },
): Usage {
  return {
    model: answeredBy(answer, model),
    inputTokens: answer.usage?.inputTokens ?? 0,
    outputTokens: answer.usage?.outputTokens ?? 0,
  };
}

/**
 * What one request cost in dollars: its tokens at the model's price, or at its
 * long-prompt price when the request's own prompt is over that size. The input
 * tokens are the whole prompt; those read from the cache or written to it are
 * part of them, at their own rates.
 */
export function requestCost(
  model: Model,
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  },
): number {
  const { cacheReadTokens = 0, cacheWriteTokens = 0 } = usage;
  const price =
    model.longPrompt !== undefined && usage.inputTokens > model.longPrompt.over
      ? model.longPrompt.price
      : model.price;
  const input =
    usage.inputTokens +
    cacheReadTokens * ((model.cacheRead ?? 1) - 1) +
    cacheWriteTokens * (cacheWrite - 1);
  return (input * price.input + usage.outputTokens * price.output) / 1_000_000;
}
