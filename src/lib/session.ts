// A conversation with a model: the provider and model answering it, the system
// prompt, the messages so far and the tokens each turn used. cli/chat.ts runs
// this file in Node, outside Next.js, so it imports by relative path.

import type { Effort, Message, Model, Provider, Usage } from "./providers.ts";
import { systemPrompt } from "./system-prompt.ts";

/** One question and its reply, with the model that answered and what it used. */
export type Turn = { provider: string; model: Model; usage: Usage };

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
};

export class Session {
  provider: Provider;
  model: Model;
  system: string;
  maxTokens: number | undefined;
  effort: Effort | undefined;
  temperature: number | undefined;
  readonly messages: Message[] = [];
  readonly turns: Turn[] = [];
  // Replies that came back with no text: they keep nothing in the
  // conversation, but their tokens were billed.
  readonly #empty: Turn[] = [];

  constructor(options: SessionOptions) {
    this.provider = options.provider;
    this.model = findModel(options.provider, options.model);
    this.system = options.system ?? systemPrompt;
    this.maxTokens = options.maxTokens;
    this.effort = options.effort;
    this.temperature = options.temperature;
  }

  /** Switches the provider and model for the turns that follow; the conversation carries over. */
  use(provider: Provider, model?: string): void {
    const found = findModel(provider, model);
    this.provider = provider;
    this.model = found;
  }

  /**
   * Sends text with the whole conversation so far and streams the reply to
   * onText. Both messages are kept only when the reply arrives in full: a turn
   * that fails leaves the conversation as it was, and its error reaches the caller.
   */
  async send(text: string, onText: (text: string) => void): Promise<Usage> {
    // The provider and model that answer this turn, even if use() runs
    // while the reply streams.
    const { provider, model } = this;
    const question: Message = { role: "user", content: text };
    let reply = "";

    const usage = await provider.stream(
      {
        messages: [...this.messages, question],
        model: model.id,
        system: this.system,
        maxTokens: this.maxTokens,
        // Only the options this provider takes, so a start-up --effort
        // isn't sent to a provider switched to later.
        ...(provider.options.includes("effort") ? { effort: this.effort } : {}),
        ...(provider.options.includes("temperature")
          ? { temperature: this.temperature }
          : {}),
      },
      (piece) => {
        reply += piece;
        onText(piece);
      },
    );
    // The API refuses an empty assistant message, so keeping one would break
    // every later turn.
    const turn = { provider: provider.name, model, usage };
    if (reply === "") {
      this.#empty.push(turn);
      throw new Error("The model sent no text.");
    }

    this.messages.push(question, { role: "assistant", content: reply });
    this.turns.push(turn);
    return usage;
  }

  /** The names of the providers that have answered, counting replies that came back empty. */
  providers(): string[] {
    const turns = [...this.turns, ...this.#empty];
    return [...new Set(turns.map((turn) => turn.provider))];
  }

  /**
   * The tokens and dollars of every turn, each priced by the model that
   * answered it at the price for its prompt's length, counting replies that
   * came back empty. Only the turns of the provider named, when one is.
   */
  cost(provider?: string): Cost {
    let inputTokens = 0;
    let outputTokens = 0;
    let dollars = 0;
    for (const turn of [...this.turns, ...this.#empty]) {
      if (provider !== undefined && turn.provider !== provider) continue;
      const { model, usage } = turn;
      inputTokens += usage.inputTokens;
      outputTokens += usage.outputTokens;
      const price =
        model.longPrompt !== undefined &&
        usage.inputTokens > model.longPrompt.over
          ? model.longPrompt.price
          : model.price;
      dollars +=
        (usage.inputTokens * price.input + usage.outputTokens * price.output) /
        1_000_000;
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
