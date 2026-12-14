// The models each provider serves, with their prices. Their own module, with
// no imports, so config.ts can check CHAT_MODEL against the list without
// loading providers.ts, which imports config.ts. cli/chat.ts runs this file
// in Node, outside Next.js.

/** A price in dollars per million tokens. */
export type Price = { input: number; output: number };

/** A model a provider serves, with its published price. */
export type Model = {
  id: string;
  price: Price;
  /** A higher price for every token of a reply whose prompt is over a number of input tokens. */
  longPrompt?: { over: number; price: Price };
};

/** Claude, the first being the default in the terminal and on the web. */
export const anthropicModels = [
  {
    id: "claude-haiku-5-5",
    price: { input: 0.1, output: 0.5 },
    longPrompt: { over: 100_000, price: { input: 0.5, output: 2.5 } },
  },
  { id: "claude-sonnet-5-5", price: { input: 2, output: 10 } },
] as const satisfies readonly Model[];

/** Open models run on this machine by Ollama, so their tokens cost nothing. */
export const qwenModels = [
  { id: "qwen3.5:9b", price: { input: 0, output: 0 } },
] as const satisfies readonly Model[];

/** The model with this id, from either provider's list, or undefined. */
export function findModel(id: string): Model | undefined {
  return [...anthropicModels, ...qwenModels].find((model) => model.id === id);
}

/**
 * What one request cost in dollars: its tokens at the model's price, or at its
 * long-prompt price when the request's own prompt is over that size.
 */
export function requestCost(
  model: Model,
  usage: { inputTokens: number; outputTokens: number },
): number {
  const price =
    model.longPrompt !== undefined && usage.inputTokens > model.longPrompt.over
      ? model.longPrompt.price
      : model.price;
  return (
    (usage.inputTokens * price.input + usage.outputTokens * price.output) /
    1_000_000
  );
}
