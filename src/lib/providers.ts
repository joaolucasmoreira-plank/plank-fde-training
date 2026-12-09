import "server-only";

import Anthropic from "@anthropic-ai/sdk";

// A relative path with its extension, not "@/lib/config": cli/chat.ts runs
// this file in Node, outside Next.js, where the alias doesn't resolve.
import { config } from "./config.ts";

/** A price in dollars per million tokens. */
export type Price = { input: number; output: number };

/** A model a provider serves, with its published price. */
export type Model = {
  id: string;
  price: Price;
  /** A higher price for every token of a reply whose prompt is over a number of input tokens. */
  longPrompt?: { over: number; price: Price };
};

/** One message of a conversation. */
export type Message = { role: "user" | "assistant"; content: string };

/** How much thinking a reply gets. The model's own default when left out. */
export const efforts = ["low", "medium", "high"] as const;
export type Effort = (typeof efforts)[number];

/** What to ask a model. */
export type Completion = {
  messages: Message[];
  /** A model id from the provider's list. The first model when left out. */
  model?: string;
  system?: string;
  /** The most tokens the reply may use. 16,000 when left out. */
  maxTokens?: number;
  effort?: Effort;
};

/** The tokens one reply used. */
export type Usage = { inputTokens: number; outputTokens: number };

/** A model API: its models, the first being the default, and a way to stream a reply. */
export type Provider = {
  name: string;
  models: readonly Model[];
  /** Passes each piece of the reply's text to onText, in order, then resolves with the tokens used. */
  stream(
    completion: Completion,
    onText: (text: string) => void,
  ): Promise<Usage>;
};

export const defaultMaxTokens = 16_000;

export const anthropicModels = [
  {
    id: "claude-haiku-5-5",
    price: { input: 0.1, output: 0.5 },
    longPrompt: { over: 100_000, price: { input: 0.5, output: 2.5 } },
  },
  { id: "claude-sonnet-5-5", price: { input: 2, output: 10 } },
] as const satisfies readonly Model[];

export type AnthropicOptions = {
  /** Defaults to config.anthropicApiKey. */
  apiKey?: string;
  /** Replaces the network, for tests. */
  fetch?: typeof fetch;
};

export function anthropic(options: AnthropicOptions = {}): Provider {
  const apiKey = options.apiKey ?? config.anthropicApiKey;
  // Without a key the app still runs: only a call to the model fails.
  const client =
    apiKey === undefined
      ? undefined
      : new Anthropic({ apiKey, maxRetries: 3, fetch: options.fetch });

  return {
    name: "Anthropic",
    models: anthropicModels,
    async stream(completion, onText) {
      if (client === undefined) {
        throw new Error(
          "ANTHROPIC_API_KEY is not set. Add it to .env.local, or to the environment, to call Anthropic.",
        );
      }

      const stream = client.messages.stream({
        model: completion.model ?? anthropicModels[0].id,
        max_tokens: completion.maxTokens ?? defaultMaxTokens,
        messages: completion.messages,
        ...(completion.system === undefined
          ? {}
          : { system: completion.system }),
        ...(completion.effort === undefined
          ? {}
          : { output_config: { effort: completion.effort } }),
      });
      stream.on("text", (text) => onText(text));

      // The final message carries the usage from the last message_delta event.
      const { usage } = await stream.finalMessage();
      return {
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
      };
    },
  };
}
