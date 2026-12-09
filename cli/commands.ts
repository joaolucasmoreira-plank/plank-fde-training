// The chat's flags and slash commands, as plain functions over a Session, so
// tests can run them without a terminal. Node runs this file outside Next.js,
// so it imports by relative path.

import { parseArgs } from "node:util";

import { efforts, type Effort, type Provider } from "../src/lib/providers.ts";
import { Session } from "../src/lib/session.ts";

/** The providers the chat can use, by the name its flags and commands take. */
export type Providers = Record<string, Provider>;

export type Flags = {
  provider: string;
  model?: string;
  effort?: Effort;
  maxTokens?: number;
};

export const usage = `Usage: pnpm chat [--provider <name>] [--model <id>] [--effort low|medium|high] [--max-tokens <n>]`;

/** A flag value the chat can't start with. Its message says what's allowed. */
export class FlagError extends Error {}

/** Reads the chat's flags, throwing a FlagError for anything it can't use. */
export function parseFlags(args: string[], providers: Providers): Flags {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        provider: { type: "string" },
        model: { type: "string" },
        effort: { type: "string" },
        "max-tokens": { type: "string" },
      },
    }));
  } catch (error) {
    throw new FlagError(`${(error as Error).message}\n${usage}`);
  }

  const names = Object.keys(providers);
  const provider = values.provider ?? names[0];
  if (!names.includes(provider)) {
    throw new FlagError(
      `--provider must be one of: ${names.join(", ")}. Got "${provider}".`,
    );
  }

  const ids = providers[provider].models.map((model) => model.id);
  if (values.model !== undefined && !ids.includes(values.model)) {
    throw new FlagError(
      `--model must be one of ${provider}'s models: ${ids.join(", ")}. Got "${values.model}".`,
    );
  }

  if (
    values.effort !== undefined &&
    !(efforts as readonly string[]).includes(values.effort)
  ) {
    throw new FlagError(
      `--effort must be one of: ${efforts.join(", ")}. Got "${values.effort}".`,
    );
  }

  let maxTokens: number | undefined;
  const rawMaxTokens = values["max-tokens"];
  if (rawMaxTokens !== undefined) {
    maxTokens = Number(rawMaxTokens);
    if (
      !/^\d+$/.test(rawMaxTokens) ||
      !Number.isSafeInteger(maxTokens) ||
      maxTokens < 1
    ) {
      throw new FlagError(
        `--max-tokens must be a whole number of at least 1. Got "${rawMaxTokens}".`,
      );
    }
  }

  return {
    provider,
    model: values.model,
    effort: values.effort as Effort | undefined,
    maxTokens,
  };
}

export const help = `Commands:
  /model                      list the providers and their models
  /model <model>              switch to another model of this provider
  /model <provider> [model]   switch provider, to its first model or the one named
  /system                     show the system prompt
  /system <text>              replace the system prompt
  /cost                       tokens and dollars so far
  /help                       this list
  /exit                       leave the chat (Ctrl+D or Ctrl+C work too)
Anything else is sent to the model.`;

/** What a command prints, and whether the chat should end. */
export type CommandResult = { output: string; exit?: boolean };

/** Runs one slash command against the session. */
export function runCommand(
  line: string,
  session: Session,
  providers: Providers,
): CommandResult {
  const trimmed = line.trim();
  const [name] = trimmed.split(/\s+/, 1);
  const rest = trimmed.slice(name.length).trim();

  switch (name) {
    case "/model":
      return { output: model(rest, session, providers) };
    case "/system":
      if (rest === "") return { output: session.system };
      session.system = rest;
      return { output: "System prompt replaced." };
    case "/cost":
      return { output: cost(session) };
    case "/help":
      return { output: help };
    case "/exit":
      return { output: cost(session), exit: true };
    default:
      return { output: `Unknown command ${name}. Try /help.` };
  }
}

function model(args: string, session: Session, providers: Providers): string {
  const words = args === "" ? [] : args.split(/\s+/);

  if (words.length === 0) {
    return Object.entries(providers)
      .map(([key, provider]) => {
        const lines = provider.models.map((model) => {
          const current =
            provider === session.provider && model === session.model;
          return `${current ? "*" : " "} ${model.id}  ($${model.price.input} in, $${model.price.output} out per million tokens)`;
        });
        return [key, ...lines].join("\n");
      })
      .join("\n\n");
  }
  if (words.length > 2) return "Usage: /model [provider] [model]";

  let provider = session.provider;
  let id: string | undefined = words[0];
  if (Object.hasOwn(providers, words[0])) {
    provider = providers[words[0]];
    id = words[1];
  } else if (words.length === 2) {
    const names = Object.keys(providers).join(", ");
    return `No provider "${words[0]}". Providers: ${names}.`;
  }

  try {
    session.use(provider, id);
  } catch (error) {
    return (error as Error).message;
  }
  return `Now using ${session.model.id} (${session.provider.name}).`;
}

function cost(session: Session): string {
  const { inputTokens, outputTokens, dollars } = session.cost();
  const turns = session.turns.length;
  return `${turns} ${turns === 1 ? "turn" : "turns"}: ${inputTokens} input tokens, ${outputTokens} output tokens, $${dollars.toFixed(4)}`;
}
