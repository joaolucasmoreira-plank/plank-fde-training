// The chat's flags and slash commands, as plain functions over a Session, so
// tests can run them without a terminal. Node runs this file outside Next.js,
// so it imports by relative path.

import type { Interface } from "node:readline";
import { parseArgs } from "node:util";

import type { Stopped } from "../src/lib/agent.ts";
import {
  investigate,
  type InvestigateOptions,
  type Investigation,
  type Entry,
} from "../src/lib/investigate.ts";

import {
  anthropic,
  efforts,
  maxRounds,
  maxTemperature,
  type Effort,
  type Option,
  type Provider,
  type Stop,
} from "../src/lib/providers.ts";
import {
  research,
  type ResearchOptions,
  type ResearchResult,
} from "../src/lib/research.ts";
import { findModel, googleModels } from "../src/lib/models.ts";
import { modelFor } from "../src/lib/routing.ts";
import { Email } from "../src/lib/people.ts";
import type { Reply, ReplyOptions } from "../src/lib/reply.ts";
import type { TraceEntry } from "../src/lib/reply-hooks.ts";
import { Session, type Cost } from "../src/lib/session.ts";
import type { ToolCall } from "../src/lib/tool.ts";
import { recordTrace } from "../src/lib/tracing.ts";

/** The providers the chat can use, by the name its flags and commands take. */
export type Providers = Record<string, Provider>;

export type Flags = {
  provider: string;
  model?: string;
  effort?: Effort;
  temperature?: number;
  maxTokens?: number;
  /** The admin whose GitHub token files and comments. */
  as?: string;
};

export const usage = `Usage: pnpm chat [--provider <name>] [--model <id>] [--effort low|medium|high] [--temperature <0-2>] [--max-tokens <n>] [--as <email>]`;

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
        temperature: { type: "string" },
        "max-tokens": { type: "string" },
        as: { type: "string" },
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

  let temperature: number | undefined;
  const rawTemperature = values.temperature;
  if (rawTemperature !== undefined) {
    temperature = Number(rawTemperature);
    if (!/^\d+(\.\d+)?$/.test(rawTemperature) || temperature > maxTemperature) {
      throw new FlagError(
        `--temperature must be a number from 0 to ${maxTemperature}. Got "${rawTemperature}".`,
      );
    }
  }

  for (const option of ["effort", "temperature"] as const) {
    if (values[option] !== undefined) {
      takes(option, provider, providers);
    }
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

  const as = values.as === undefined ? undefined : Email.safeParse(values.as);
  if (as && !as.success) {
    throw new FlagError(`--as must be an email. Got "${values.as}".`);
  }

  return {
    provider,
    model: values.model,
    effort: values.effort as Effort | undefined,
    temperature,
    maxTokens,
    as: as?.data,
  };
}

// Throws a FlagError when the provider doesn't take the option, naming the ones that do.
function takes(option: Option, provider: string, providers: Providers) {
  if (providers[provider].options.includes(option)) return;
  const others = Object.keys(providers).filter((name) =>
    providers[name].options.includes(option),
  );
  throw new FlagError(
    others.length === 0
      ? `--${option} doesn't apply to any provider.`
      : `--${option} doesn't apply to ${provider}, only to: ${others.join(", ")}.`,
  );
}

export const help = `Commands:
  /model                      list the providers and their models
  /model <model>              switch to another model of this provider
  /model <provider> [model]   switch provider, to its first model or the one named
  /system                     show the system prompt
  /system <text>              replace the system prompt
  /research <question>        answer from the policies and the web, citing each fact
  /investigate <question>     search the documents and the web, ending with a sourced report and its cost
  /reply <question>           draft a reply through the researcher, writer and safety editor
  /cost                       tokens and dollars so far
  /help                       this list
  /exit                       leave the chat (Ctrl+D or Ctrl+C work too)
Anything else is sent to the model.

Start-up flags: --effort applies to anthropic only, --temperature to qwen
only, --max-tokens to both. After /model switches provider, a flag it doesn't
take is left out.`;

/**
 * What a command prints, and whether the chat should end. For /research,
 * /investigate and /reply, the question for the chat to run: each shows its
 * steps as they happen, so the chat runs it.
 */
export type CommandResult = {
  output: string;
  exit?: boolean;
  research?: string;
  investigate?: string;
  reply?: string;
};

/** What /investigate says on a provider the agent loop can't run. */
export const investigateOnAnthropic =
  "/investigate runs on Anthropic. Switch with /model anthropic";

/** What /reply says on a provider the pipeline can't run. */
export const replyOnAnthropic =
  "/reply runs on Anthropic. Switch with /model anthropic";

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
    case "/research":
      if (rest === "") return { output: "Usage: /research <question>" };
      return { output: "", research: rest };
    case "/investigate":
      if (rest === "") return { output: "Usage: /investigate <question>" };
      // The agent loop runs on the AI SDK, which reaches Qwen only through
      // the terminal's own Ollama client.
      if (session.provider !== providers.anthropic) {
        return { output: investigateOnAnthropic };
      }
      return { output: "", investigate: rest };
    case "/reply":
      if (rest === "") return { output: "Usage: /reply <question>" };
      // The pipeline picks its own Anthropic models, whatever the session's.
      if (session.provider !== providers.anthropic) {
        return { output: replyOnAnthropic };
      }
      return { output: "", reply: rest };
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

// The whole conversation's tokens and dollars and, once more than one
// provider has answered, each provider's share. A turn is a message sent,
// even one whose reply came back empty; a research chain's requests add
// tokens and dollars but no turns.
function cost(session: Session): string {
  const total = costLine(session.turnCount(), session.cost());
  const names = session.providers();
  if (names.length < 2) return total;
  const lines = names.map(
    (name) =>
      `  ${name}: ${costLine(session.turnCount(name), session.cost(name))}`,
  );
  return [total, ...lines].join("\n");
}

function costLine(turns: number, cost: Cost): string {
  return `${turns} ${turns === 1 ? "turn" : "turns"}: ${cost.inputTokens} input tokens, ${cost.outputTokens} output tokens, $${cost.dollars.toFixed(4)}`;
}

/** What the chat shows while research runs. */
export type ResearchOutput = {
  step(message: string): void;
  text(delta: string): void;
};

/**
 * Researches a question with the session's provider, counting each of the
 * chain's requests in the session's cost, even when a later one fails. The
 * answer stays out of the conversation.
 */
export function runResearch(
  question: string,
  session: Session,
  output: ResearchOutput,
  options?: ResearchOptions,
): Promise<ResearchResult> {
  const { provider } = session;
  return research(
    question,
    provider,
    {
      step: output.step,
      text: output.text,
      spend: (model, usage) => session.record(model, usage, provider.name),
    },
    options,
  );
}

/** What the chat shows while an investigation runs: each log entry, as it happens. */
export type InvestigationOutput = (entry: Entry) => void;

/**
 * Investigates a question on the research task's model, whatever the
 * session's own model, counting each model call in the session's cost at its own model's price as
 * it answers, even when a later one fails. The report stays out of the
 * conversation. Tests pass a model of their own.
 */
export function runInvestigation(
  question: string,
  session: Session,
  output: InvestigationOutput,
  options: Partial<
    Pick<
      InvestigateOptions,
      "braveSearchApiKey" | "embedder" | "browser" | "reader"
    >
  > & { model?: Parameters<typeof investigate>[1] } = {},
): Promise<Investigation> {
  const { model, ...rest } = options;
  return investigate(question, model ?? modelFor("research"), {
    // Whoever runs the terminal has the database's password.
    level: "admin",
    ...rest,
    on: output,
    onSpend: (id, usage) => {
      const answered = findModel(id);
      // The agent loop checks the model has a price before it starts.
      if (answered === undefined) return;
      const onGoogle = googleModels.some((google) => google.id === id);
      session.record(answered, usage, onGoogle ? "Google" : anthropic().name);
    },
  });
}

const marks = { thought: "·", tool: "⚙", done: "✓" };

/** Why a run stopped, when it wasn't by finishing. */
const stops: Partial<Record<Stopped, string>> = {
  cut: "cut off at its length limit, ",
  steps: "stopped at its step limit, ",
  dollars: "stopped at its dollar limit, ",
  time: "stopped at its time limit, ",
};

const two = (n: number) => String(n).padStart(2, "0");

/**
 * One log entry as the chat shows it, on one line: the local clock, then what it thought, called or finished with.
 */
export function logLine(entry: Entry): string {
  const at = new Date(entry.at);
  const clock = [at.getHours(), at.getMinutes(), at.getSeconds()]
    .map(two)
    .join(":");
  const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
  let body: string;
  switch (entry.kind) {
    case "thought":
      body = shown(oneLine(entry.text), 160);
      break;
    case "tool":
      body = describeCall({ ...entry, result: oneLine(entry.result) }, 160);
      break;
    case "done":
      body = `${stops[entry.outcome] ?? ""}${entry.steps} ${entry.steps === 1 ? "step" : "steps"}, $${entry.dollars.toFixed(4)}`;
  }
  return `${clock} ${marks[entry.kind]} ${body}`;
}

/**
 * Drafts a reply through the pipeline, counting what each of its models used
 * in the session's cost. The reply stays out of the conversation. Tests pass
 * a run of their own.
 */
export async function runPipelineReply(
  question: string,
  session: Session,
  onTrace: (entry: TraceEntry) => void,
  // Loaded on the first /reply, so the chat starts without the Agent SDK.
  run: (question: string, options: ReplyOptions) => Promise<Reply> = (
    question,
    options,
  ) =>
    import("../src/lib/reply.ts").then(({ runReply }) =>
      runReply(question, options),
    ),
): Promise<Reply> {
  const reply = await run(question, { onTrace });
  // Each model's tokens as sent, cache reads and writes included, at the
  // dollars the SDK billed: the session's price knows nothing of the cache.
  for (const used of reply.usage) {
    const { inputTokens, outputTokens, dollars } = used;
    const model = findModel(used.model);
    if (model !== undefined) {
      session.record(
        model,
        { inputTokens, outputTokens },
        anthropic().name,
        dollars,
      );
    }
    // The Agent SDK calls the models itself, and gives each one's totals
    // with no time.
    await recordTrace({
      person: "terminal",
      name: "reply",
      prompt: "workbot/reply@2",
      model: used.model,
      tokens: {
        input: inputTokens,
        output: outputTokens,
        cacheRead: used.cacheReadTokens,
      },
      dollars,
      ms: null,
    });
  }
  return reply;
}

/** A traced moment as the chat shows it, such as `18:56:14 orchestrator → researcher`. */
export function traceLine({
  time,
  agent,
  event,
  tool,
  subagent,
}: TraceEntry): string {
  const at = time.slice(11, 19);
  const target = subagent ?? tool;
  const arrow = {
    handoff: `→ ${target}`,
    return: `← ${target}`,
    blocked: `✗ ${target} refused by a hook`,
    call: `calls ${target}`,
    result: `got ${target}`,
  }[event];
  // The names come from the model, which reads the question.
  return printable(`${at} ${agent} ${arrow}`);
}

/** How a reply ended, and its dollars, said after it. */
export function replyLine({ status, dollars }: Reply): string {
  const said = {
    approved: "approved by the safety editor",
    not_approved: "not approved after 2 revisions: left for a person to finish",
    unfinished: "unfinished",
  }[status];
  return `${said}, $${dollars.toFixed(4)}`;
}

/**
 * A tool call as the chat shows it: the tool's name and input and, when it
 * failed, why. A ticket tool that writes also shows what it did, so the person
 * has the link even when the model's reply never comes. Input is cut at
 * `inputLength` characters, 160 for an investigation, whose calls carry whole
 * findings and reports.
 */
export function describeCall(call: ToolCall, inputLength = 200): string {
  const [did] = call.result.split("\n");
  const outcome = call.failed
    ? ` failed: ${shown(call.result)}`
    : ["file_ticket", "comment_on_ticket"].includes(call.name)
      ? `\n${shown(did, 300)}`
      : "";
  const input = shown(JSON.stringify(call.input) ?? "{}", inputLength);
  return `${printable(call.name)} ${input}${outcome}`;
}

// At most a line's worth, so a long note or error doesn't fill the screen.
function shown(text: string, length = 200): string {
  const line = printable(text);
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

// The model chooses a call's name, and a failure can quote its input: control
// characters, such as escape sequences that clear the screen or fake a prompt,
// show as \u escapes instead of reaching the terminal. With keepLines, line
// breaks and tabs stay, for text read as paragraphs, such as a research answer
// that can quote a web page. Characters that reverse the direction of text or
// break lines in some terminals (U+200E, U+200F, U+202A to U+202E, U+2066 to
// U+2069, U+2028, U+2029) are escaped too, so an address can't read as another.
// U+200D stays: joined emoji need it.
export function printable(text: string, { keepLines = false } = {}): string {
  return text.replace(
    keepLines
      ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
      : /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * Shows a person the whole text a tool would send, and asks. Only `y` or
 * `yes`, typed after the question, agrees. Without an input, such as when the
 * chat's text is piped in or out, nobody can both see the text and answer, so
 * the answer is no.
 */
export async function confirmSend(
  preview: string,
  input: Interface | null,
  print: (text: string) => void = console.log,
): Promise<boolean> {
  print(`\n\n${printable(preview, { keepLines: true })}\n`);
  if (!input) {
    print("Nothing was sent: only a person at a terminal can say yes.");
    return false;
  }
  return askYes("Send this to GitHub?", input);
}

/** Asks a person a yes or no question. Only `y` or `yes` agrees. */
export async function askYes(
  question: string,
  input: Interface,
): Promise<boolean> {
  const answer = await new Promise<string>((resolve) => {
    // Ctrl+D closes the input, and the question would never be answered.
    const closed = () => resolve("");
    input.once("close", closed);
    input.question(`${question} (yes/no) `, (line) => {
      input.off("close", closed);
      resolve(line);
    });
  });
  return /^(y|yes)$/i.test(answer.trim());
}

/** Why a reply ended early, said after it. */
export function stopNote(stop: Exclude<Stop, "done">): string {
  return stop === "cut_off"
    ? "(cut off at the token limit)"
    : `(stopped after ${maxRounds} rounds of tool calls)`;
}
