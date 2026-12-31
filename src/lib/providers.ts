import "server-only";

import Anthropic from "@anthropic-ai/sdk";

// A relative path with its extension, not "@/lib/config": cli/chat.ts runs
// this file in Node, outside Next.js, where the alias doesn't resolve.
import { config } from "./config.ts";
import {
  anthropicModels,
  qwenModels,
  type Model,
  type Price,
  findModel,
  requestCost,
} from "./models.ts";
import {
  runTool,
  toolSchema,
  type Tool,
  type ToolCall,
  type ToolLevel,
} from "./tool.ts";
import { startTrace } from "./tracing.ts";

// The model lists live in models.ts, which config.ts can import without a
// cycle. Exported from here too, as they always were.
export { anthropicModels, qwenModels, type Model, type Price };

/** What a model's tokens cost in dollars; 0 for a model with no published price. */
export function costOf(
  modelId: string,
  usage: { inputTokens: number; outputTokens: number },
): number {
  const model = findModel(modelId);
  return model === undefined ? 0 : requestCost(model, usage);
}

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
  /** The most tokens the reply may use. 2,000 when left out. */
  maxTokens?: number;
  effort?: Effort;
  /** How random the reply is, from 0 to 2. The model's own default when left out. */
  temperature?: number;
  /** The tools the model may call. None when left out. */
  tools?: readonly Tool[];
  /** The level of whoever is asking, which each tool checks. Public when left out. */
  level?: ToolLevel;
};

/** What a provider reports while a reply streams. */
export type StreamEvents = {
  /** Each piece of the reply's text, in order. */
  text(delta: string): void;
  /** Each tool call, once it has run. */
  tool?(call: ToolCall): void;
  /**
   * Each request's tokens, as soon as it ends: a later request that fails
   * doesn't take back what the earlier ones cost.
   */
  usage?(usage: Usage): void;
};

/**
 * Why a reply ended: the model finished, the token limit cut it off, or it
 * still wanted tools after the most rounds a turn may take.
 */
export type Stop = "done" | "cut_off" | "rounds";

/**
 * How a reply ended and the tokens each of its requests used, in order: a
 * model's price for a long prompt depends on each request's own prompt.
 */
export type Reply = { usage: Usage[]; stop: Stop };

/** The most requests one reply sends the model: each round runs the tools the last one asked for. */
export const maxRounds = 8;

/** The completion options a provider may or may not take. One it doesn't take is left out of its requests. */
export type Option = "effort" | "temperature";

/** The tokens one request used. */
export type Usage = {
  /** The whole prompt: what was read from the cache and written to it included. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

/** A model API: its models, the first being the default, and a way to stream a reply. */
export type Provider = {
  name: string;
  models: readonly Model[];
  /** The options it sends to its models. */
  options: readonly Option[];
  /**
   * Streams a reply, running the tools the model calls and sending their
   * results back until it stops asking, for at most maxRounds requests. A
   * reply that stops for any reason but a tool call, a cut-off one included,
   * runs nothing more.
   */
  stream(completion: Completion, events: StreamEvents): Promise<Reply>;
};

export const defaultMaxTokens = 2_000;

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
    async stream(completion, events) {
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

      const tools = completion.tools ?? [];
      const messages: Anthropic.MessageParam[] = [...completion.messages];
      const usage: Usage[] = [];
      // The same every round, so built once.
      const definitions = tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: toolSchema(tool),
      }));

      for (let round = 1; ; round++) {
        const model = completion.model ?? anthropicModels[0].id;
        const endTrace = startTrace(model);
        const stream = client.messages.stream({
          model,
          max_tokens: completion.maxTokens ?? defaultMaxTokens,
          messages,
          ...(completion.system === undefined
            ? {}
            : {
                // The mark caches the tools too, which come before the system prompt.
                system: [
                  {
                    type: "text" as const,
                    text: completion.system,
                    cache_control: { type: "ephemeral" as const },
                  },
                ],
              }),
          ...(completion.effort === undefined
            ? {}
            : { output_config: { effort: completion.effort } }),
          ...(definitions.length === 0 ? {} : { tools: definitions }),
        });
        stream.on("text", (text) => events.text(text));

        let message: Anthropic.Message;
        try {
          // The final message carries the usage from the last message_delta event.
          message = await stream.finalMessage();
        } catch (error) {
          // A reply that fails after it started was billed for what the API
          // reported so far: its whole prompt, from message_start, and the
          // output tokens of the last message_delta, if any arrived.
          const partial = stream.currentMessage?.usage;
          if (partial !== undefined) {
            events.usage?.(usageOf(tokensOf(partial)));
          }
          await endTrace({ error, tokens: partial && tokensOf(partial) });
          throw error;
        }
        const spent = usageOf(tokensOf(message.usage));
        usage.push(spent);
        events.usage?.(spent);
        await endTrace({ tokens: tokensOf(message.usage) });

        // A tool_use block in a reply cut off at the limit may hold half its
        // input: only a reply that stopped to call tools runs them.
        if (
          message.stop_reason === "max_tokens" ||
          message.stop_reason === "model_context_window_exceeded"
        ) {
          return { usage, stop: "cut_off" };
        }
        const calls = message.content.filter(
          (block) => block.type === "tool_use",
        );
        if (message.stop_reason !== "tool_use" || calls.length === 0) {
          return { usage, stop: "done" };
        }
        if (round === maxRounds) return { usage, stop: "rounds" };

        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const block of calls) {
          const call = await runTool(tools, block.name, block.input, {
            level: completion.level,
          });
          events.tool?.(call);
          results.push({
            type: "tool_result",
            tool_use_id: block.id,
            content: call.result,
            ...(call.failed ? { is_error: true } : {}),
          });
        }
        messages.push(
          { role: "assistant", content: message.content },
          { role: "user", content: results },
        );
      }
    },
  };
}

// The API counts cached tokens apart from the rest of the prompt.
function tokensOf(usage: Anthropic.Usage) {
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  return {
    input: usage.input_tokens + cacheRead + cacheWrite,
    output: usage.output_tokens,
    cacheRead,
    cacheWrite,
  };
}

function usageOf(tokens: ReturnType<typeof tokensOf>): Usage {
  return {
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    cacheReadTokens: tokens.cacheRead,
    cacheWriteTokens: tokens.cacheWrite,
  };
}

/** The tokens of prompt and reply Qwen can see at once: Ollama's default is much smaller. */
export const contextTokens = 32_768;

/** The highest temperature Ollama takes. */
export const maxTemperature = 2;

export type QwenOptions = {
  /** Where Ollama listens. Defaults to its own default, http://localhost:11434. */
  host?: string;
  /** Replaces the network, for tests. */
  fetch?: typeof fetch;
};

type OllamaToolCall = {
  function: { name: string; arguments: unknown; [key: string]: unknown };
  [key: string]: unknown;
};

// A message of Ollama's chat: the assistant's carries the tool calls it
// made, and each result goes back as a tool message naming its tool.
type OllamaMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
};

// One line of Ollama's streamed reply. The last one has done: true, why it
// stopped and the token counts; an error mid-stream comes as a line with only
// an error. Tool calls arrive whole, on a line of their own.
type OllamaLine = {
  message?: { content?: string; tool_calls?: OllamaToolCall[] };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
};

// A tool as Ollama's chat API takes it.
type OllamaTool = {
  type: "function";
  function: { name: string; description: string; parameters: object };
};

// What one request to Ollama brought back.
type OllamaRound = {
  usage: Usage;
  content: string;
  toolCalls: OllamaToolCall[];
  doneReason: string | undefined;
};

/** Qwen through Ollama's chat API, on this machine. */
export function qwen(options: QwenOptions = {}): Provider {
  const host = options.host ?? "http://localhost:11434";
  const fetchOllama = options.fetch ?? fetch;

  // Sends the conversation once and streams the reply's text to onText.
  async function chat(
    completion: Completion,
    messages: OllamaMessage[],
    tools: OllamaTool[],
    onText: (text: string) => void,
  ): Promise<OllamaRound> {
    const model = completion.model ?? qwenModels[0].id;

    let response: Response;
    try {
      response = await fetchOllama(`${host}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          messages,
          ...(tools.length === 0 ? {} : { tools }),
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
    let content = "";
    const toolCalls: OllamaToolCall[] = [];
    let doneReason: string | undefined;
    const read = (line: string) => {
      if (line.trim() === "") return;
      let data: OllamaLine;
      try {
        data = JSON.parse(line) as OllamaLine;
      } catch {
        // Without the line, which may hold the reply: traces keep this message.
        throw new Error("Ollama sent a line that isn't JSON");
      }
      if (data.error !== undefined) {
        throw new Error(`Ollama failed: ${data.error}`);
      }
      const text = data.message?.content;
      if (text) {
        content += text;
        onText(text);
      }
      toolCalls.push(...(data.message?.tool_calls ?? []));
      if (data.done) {
        doneReason = data.done_reason;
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
    return { usage, content, toolCalls, doneReason };
  }

  return {
    name: "Qwen",
    models: qwenModels,
    options: ["temperature"],
    async stream(completion, events) {
      const tools = completion.tools ?? [];
      const messages: OllamaMessage[] = [
        ...(completion.system === undefined
          ? []
          : [{ role: "system" as const, content: completion.system }]),
        ...completion.messages,
      ];
      const usage: Usage[] = [];
      // The same every round, so built once.
      const definitions = tools.map((tool): OllamaTool => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: toolSchema(tool),
        },
      }));

      for (let round = 1; ; round++) {
        const endTrace = startTrace(completion.model ?? qwenModels[0].id);
        let reply: OllamaRound;
        try {
          reply = await chat(completion, messages, definitions, events.text);
        } catch (error) {
          await endTrace({ error });
          throw error;
        }
        usage.push(reply.usage);
        events.usage?.(reply.usage);
        const { inputTokens: input, outputTokens: output } = reply.usage;
        await endTrace({ tokens: { input, output } });

        // Only a reply that ended on its own runs the tools it called: one
        // cut off at the limit may have stopped in the middle of a call.
        if (reply.doneReason === "length") return { usage, stop: "cut_off" };
        // An Ollama that leaves out done_reason still ran to the end.
        if (
          (reply.doneReason !== undefined && reply.doneReason !== "stop") ||
          reply.toolCalls.length === 0
        ) {
          return { usage, stop: "done" };
        }
        if (round === maxRounds) return { usage, stop: "rounds" };

        messages.push({
          role: "assistant",
          content: reply.content,
          tool_calls: reply.toolCalls,
        });
        for (const { function: called } of reply.toolCalls) {
          const call = await runTool(tools, called.name, called.arguments, {
            level: completion.level,
          });
          events.tool?.(call);
          messages.push({
            role: "tool",
            tool_name: called.name,
            content: call.failed ? `Error: ${call.result}` : call.result,
          });
        }
      }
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
