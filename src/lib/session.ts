// A conversation with a model: the provider and model answering it, the system
// prompt, the messages so far and the tokens each turn used. cli/chat.ts runs
// this file in Node, outside Next.js, so it imports by relative path.

import type {
  Effort,
  Message,
  Model,
  Provider,
  Reply,
  Usage,
} from "./providers.ts";
import { requestCost } from "./models.ts";
import { systemPrompt, systemVersion } from "./system-prompt.ts";
import { withTrace } from "./tracing.ts";
import { toolsFor, type Tool, type ToolCall, type ToolLevel } from "./tool.ts";
import { allowLinks, linksIn } from "./links.ts";
import { limitLinks } from "./tools.ts";

/**
 * One question and its reply, with the model that answered and what each of
 * its requests used: one, or more when the model called tools.
 */
export type Turn = {
  provider: string;
  model: Model;
  usage: Usage[];
  /** What it cost, when the caller was billed a price of its own, such as one with cache reads. */
  dollars?: number;
};

/** What a conversation has used so far. */
export type Cost = {
  inputTokens: number;
  outputTokens: number;
  dollars: number;
};

export type SessionOptions = {
  provider: Provider;
  /** A model id from the provider's list. Its first model when left out. */
  model?: string;
  /** WorkBot's system prompt when left out. */
  system?: string;
  maxTokens?: number;
  effort?: Effort;
  temperature?: number;
  /** The tools the model may call, of which it's offered those `level` reaches. None when left out. */
  tools?: readonly Tool[];
  /** The level of whoever is chatting, which each tool checks. Public when left out. */
  level?: ToolLevel;
};

/** What the session reports while a reply streams. */
export type TurnEvents = {
  text(delta: string): void;
  tool?(call: ToolCall): void;
};

export class Session {
  provider: Provider;
  model: Model;
  system: string;
  maxTokens: number | undefined;
  effort: Effort | undefined;
  temperature: number | undefined;
  readonly tools: readonly Tool[];
  readonly level: ToolLevel | undefined;
  readonly messages: Message[] = [];
  readonly turns: Turn[] = [];
  // The links read_url may read: those in the person's messages and in
  // web_search's results. Kept beside the messages, since a turn's tool
  // results aren't.
  readonly #links = new Set<string>();
  // Turns that kept nothing in the conversation, because the reply had no
  // text or a request failed, but whose tokens were billed.
  readonly #unkept: Turn[] = [];
  // Requests made outside the conversation (record), such as a research
  // chain's: billed, but not turns.
  readonly #recorded: Turn[] = [];

  constructor(options: SessionOptions) {
    this.provider = options.provider;
    this.model = findModel(options.provider, options.model);
    this.system = options.system ?? systemPrompt;
    this.maxTokens = options.maxTokens;
    this.effort = options.effort;
    this.temperature = options.temperature;
    this.tools = toolsFor(options.level, options.tools ?? []);
    this.level = options.level;
  }

  /** Switches the provider and model for the turns that follow; the conversation carries over. */
  use(provider: Provider, model?: string): void {
    const found = findModel(provider, model);
    this.provider = provider;
    this.model = found;
  }

  /**
   * Sends text with the whole conversation so far, streams the reply's text
   * and tool calls to events, and resolves with how it ended. The conversation
   * keeps the question and the reply's text, not the tool calls in between.
   * Both are kept only when the reply arrives: a turn that fails leaves the
   * conversation as it was, and its error reaches the caller.
   */
  async send(text: string, events: TurnEvents): Promise<Reply> {
    // The provider and model that answer this turn, even if use() runs
    // while the reply streams.
    const { provider, model } = this;
    const question: Message = { role: "user", content: text };
    // Added to the session's links only when the turn is kept.
    const links = new Set(this.#links);
    allowLinks(links, linksIn(text));
    const tools = limitLinks(this.tools, links);
    let reply = "";
    // Text after a tool call starts a new paragraph in the kept reply, as the
    // tool call's line split it in the chat.
    let afterTool = false;
    // The tools that ran, in order, for a reply that is only tool calls.
    const called: string[] = [];
    // Each request's tokens as it ends, kept even if a later request fails.
    const spent: Usage[] = [];

    let ended: Reply;
    try {
      ended = await withTrace(
        {
          name: "chat",
          prompt: this.system === systemPrompt ? systemVersion : "custom",
        },
        () =>
          provider.stream(
            {
              messages: [...this.messages, question],
              model: model.id,
              system: this.system,
              maxTokens: this.maxTokens,
              // Only the options this provider takes, so a start-up --effort
              // isn't sent to a provider switched to later.
              ...(provider.options.includes("effort")
                ? { effort: this.effort }
                : {}),
              ...(provider.options.includes("temperature")
                ? { temperature: this.temperature }
                : {}),
              ...(tools.length === 0 ? {} : { tools, level: this.level }),
            },
            {
              text: (piece) => {
                if (afterTool && reply !== "") reply += "\n\n";
                afterTool = false;
                reply += piece;
                events.text(piece);
              },
              tool: (call) => {
                afterTool = true;
                called.push(call.name);
                events.tool?.(call);
              },
              usage: (used) => spent.push(used),
            },
          ),
      );
    } catch (error) {
      // The turn failed, but the requests before the failure were paid for.
      if (spent.length > 0) {
        this.#unkept.push({ provider: provider.name, model, usage: spent });
      }
      throw error;
    }
    const { usage, stop } = ended;
    // A reply that only called tools still did something, such as saving a
    // note, so it stays in the conversation, saying which tools ran.
    if (reply === "" && called.length > 0) {
      reply = `(Called ${called.join(", ")}, with no reply.)`;
    }
    // The API refuses an empty assistant message, so keeping one would break
    // every later turn.
    const turn = { provider: provider.name, model, usage };
    if (reply === "") {
      this.#unkept.push(turn);
      // Cut off before any text: the caller says so, instead of an error.
      if (stop === "cut_off") return { usage, stop };
      throw new Error("The model sent no text.");
    }

    this.messages.push(question, { role: "assistant", content: reply });
    for (const link of links) this.#links.add(link);
    this.turns.push(turn);
    return { usage, stop };
  }

  /**
   * Counts a request made outside the conversation, such as one of a
   * research chain's, in cost(). It adds nothing to the messages or turns.
   * `dollars` is what it cost when that is known, such as the Agent SDK's
   * price for a run's requests; without it, the model's price is used.
   */
  record(
    model: Model,
    usage: Usage,
    provider = this.provider.name,
    dollars?: number,
  ): void {
    this.#recorded.push({ provider, model, usage: [usage], dollars });
  }

  /**
   * How many messages were sent, counting turns that failed or came back
   * empty after they were billed, but not requests made with record(). Only
   * the turns of the provider named, when one is.
   */
  turnCount(provider?: string): number {
    return [...this.turns, ...this.#unkept].filter(
      (turn) => provider === undefined || turn.provider === provider,
    ).length;
  }

  /** Every billed request, whether or not it was a turn. */
  #billed(): Turn[] {
    return [...this.turns, ...this.#unkept, ...this.#recorded];
  }

  /** The names of the providers that have been billed, counting replies that came back empty and recorded requests. */
  providers(): string[] {
    return [...new Set(this.#billed().map((turn) => turn.provider))];
  }

  /**
   * The tokens and dollars of every turn, each request priced by the model
   * that answered it at the price for its prompt's length, counting replies that
   * came back empty and recorded requests. Only the turns of the provider named, when one is.
   */
  cost(provider?: string): Cost {
    let inputTokens = 0;
    let outputTokens = 0;
    let dollars = 0;
    for (const turn of this.#billed()) {
      if (provider !== undefined && turn.provider !== provider) continue;
      const { model } = turn;
      for (const usage of turn.usage) {
        inputTokens += usage.inputTokens;
        outputTokens += usage.outputTokens;
        if (turn.dollars === undefined) dollars += requestCost(model, usage);
      }
      dollars += turn.dollars ?? 0;
    }
    return { inputTokens, outputTokens, dollars };
  }
}

function findModel(provider: Provider, id: string | undefined): Model {
  if (id === undefined) return provider.models[0];
  const model = provider.models.find((model) => model.id === id);
  if (model === undefined) {
    const ids = provider.models.map((model) => model.id).join(", ");
    throw new Error(
      `${provider.name} has no model "${id}". Its models: ${ids}.`,
    );
  }
  return model;
}
