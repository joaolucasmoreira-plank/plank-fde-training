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
  /** How random the reply is, from 0 to 2. The model's own default when left out. */
  temperature?: number;
};

/** The completion options a provider may or may not take. One it doesn't take is left out of its requests. */
export type Option = "effort" | "temperature";

/** The tokens one reply used. */
export type Usage = { inputTokens: number; outputTokens: number };

/** A model API: its models, the first being the default, and a way to stream a reply. */
export type Provider = {
  name: string;
  models: readonly Model[];
  /** The options it sends to its models. */
  options: readonly Option[];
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
  // Without a valid key the app still runs: only a call to the model fails.
  const client =
    apiKey === undefined || !apiKey.startsWith("sk-ant-")
      ? undefined
      : new Anthropic({ apiKey, maxRetries: 3, fetch: options.fetch });

  return {
    name: "Anthropic",
    models: anthropicModels,
    options: ["effort"],
    async stream(completion, onText) {
      if (apiKey === undefined) {
        throw new Error(
          "ANTHROPIC_API_KEY is not set. Add it to .env.local, or to the environment, to call Anthropic.",
        );
      }
      if (client === undefined) {
        // Never echo the value: it is a secret.
        throw new Error(
          "ANTHROPIC_API_KEY is malformed. Expected an Anthropic API key, starting with sk-ant-: check it for stray quotes or spaces.",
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

/** The tokens of prompt and reply Qwen can see at once: Ollama's default is much smaller. */
export const contextTokens = 32_768;

/** The highest temperature Ollama takes. */
export const maxTemperature = 2;

/** Open models run on this machine by Ollama, so their tokens cost nothing. */
export const qwenModels = [
  { id: "qwen3.5:9b", price: { input: 0, output: 0 } },
] as const satisfies readonly Model[];

export type QwenOptions = {
  /** Where Ollama listens. Defaults to its own default, http://localhost:11434. */
  host?: string;
  /** Replaces the network, for tests. */
  fetch?: typeof fetch;
};

// One line of Ollama's streamed reply. The last one has done: true and the
// token counts; an error mid-stream comes as a line with only an error.
type OllamaLine = {
  message?: { content?: string };
  done?: boolean;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
};

/** Qwen through Ollama's chat API, on this machine. */
export function qwen(options: QwenOptions = {}): Provider {
  const host = options.host ?? "http://localhost:11434";
  const fetchOllama = options.fetch ?? fetch;

  return {
    name: "Qwen",
    models: qwenModels,
    options: ["temperature"],
    async stream(completion, onText) {
      const model = completion.model ?? qwenModels[0].id;
      const messages =
        completion.system === undefined
          ? completion.messages
          : [
              { role: "system", content: completion.system },
              ...completion.messages,
            ];

      let response: Response;
      try {
        response = await fetchOllama(`${host}/api/chat`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model,
            messages,
            stream: true,
            // Qwen thinks before it answers by default, which is slow on a
            // laptop and isn't part of the reply.
            think: false,
            // Ollama unloads an idle model after 5 minutes, and reloading a
            // 9B model takes seconds: a chat pauses longer than that.
            keep_alive: "30m",
            options: {
              // Ollama's own window is a few thousand tokens, and it drops the
              // oldest ones past it without a word: the system prompt first.
              num_ctx: contextTokens,
              num_predict: completion.maxTokens ?? defaultMaxTokens,
              ...(completion.temperature === undefined
                ? {}
                : { temperature: completion.temperature }),
            },
          }),
        });
      } catch {
        throw new Error(
          `Ollama isn't running at ${host}. Start it with \`ollama serve\` (or \`brew services start ollama\`), then try again.`,
        );
      }

      if (!response.ok || response.body === null) {
        const error = await ollamaError(response);
        if (response.status === 404) {
          throw new Error(
            `Ollama doesn't have ${model}. Download it with \`ollama pull ${model}\`, then try again.`,
          );
        }
        throw new Error(`Ollama answered ${response.status}: ${error}`);
      }

      let usage: Usage | undefined;
      const read = (line: string) => {
        if (line.trim() === "") return;
        let data: OllamaLine;
        try {
          data = JSON.parse(line) as OllamaLine;
        } catch {
          throw new Error(`Ollama sent a line that isn't JSON: ${line}`);
        }
        if (data.error !== undefined) {
          throw new Error(`Ollama failed: ${data.error}`);
        }
        const text = data.message?.content;
        if (text) onText(text);
        if (data.done) {
          usage = {
            inputTokens: data.prompt_eval_count ?? 0,
            outputTokens: data.eval_count ?? 0,
          };
        }
      };

      // Each line is one JSON object, but a chunk can end halfway through a line.
      let buffer = "";
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop()!;
          lines.forEach(read);
        }
        read(buffer + decoder.decode());
      } catch (error) {
        // Stops Ollama generating a reply nobody will read.
        await reader.cancel().catch(() => {});
        throw error;
      }

      if (usage === undefined) {
        throw new Error("Ollama's reply ended before it was done.");
      }
      return usage;
    },
  };
}

// The error Ollama sent back, from its JSON body or as plain text.
async function ollamaError(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    return (JSON.parse(text) as { error?: string }).error ?? text;
  } catch {
    return text || response.statusText;
  }
}
