/*
The agent loop: runs one task with a model and tools until the model answers,
calls the tool that ends the task, if it has one, writes a reply its step's
cap cuts off, or runs out of steps, dollars or time.
Each step is one model call through the AI SDK; the loop runs the tools
itself, with the same definitions the terminal and chat use, so a tool that
fails, a call to a tool it wasn't given and input a schema rejects all reach
the model as error results instead of ending the run. It imports by relative
path, so the terminal or a script can run an agent outside Next.js.
*/

import {
  generateText,
  jsonSchema,
  tool as sdkTool,
  type JSONSchema7,
  type LanguageModel,
  type ModelMessage,
  type SystemModelMessage,
  type ToolSet,
} from "ai";
import { z } from "zod";

import { answeredBy, findModel, requestCost, type Model } from "./models.ts";
import { runTool, type Tool, type ToolCall, type ToolLevel } from "./tool.ts";

/** How far a run may go: model calls, dollars spent and milliseconds. */
export type AgentLimits = { steps: number; dollars: number; time: number };

/** The limits a run gets for any the caller leaves out: 15 steps, $1 and 5 minutes. */
export const defaultLimits: AgentLimits = {
  steps: 15,
  dollars: 1,
  time: 5 * 60_000,
};

/**
 * The most a single step may write, budget or not: enough for tool calls or
 * a report, and small enough that one runaway step stays cheap.
 */
export const stepOutputTokens = 16_000;

/** A tool call once it has run, with the id the model gave it. */
export type AgentToolCall = ToolCall & { id: string };

/** What a run reports while it goes, so the caller can show it live. */
export type AgentEvents = {
  /** The model's words in a step that also calls tools. */
  thought?(text: string): void;
  /** Each tool call after it runs, in the order the model made them. */
  tool?(call: AgentToolCall): void;
  /**
   * Each model call's tokens and the model that answered, as soon as it
   * does, so a caller can price every call on its own, even when a later one
   * fails.
   */
  spend?(usage: {
    model: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  }): void;
};

/**
 * Why a run ended: the model answered in text, the done tool ran, a reply
 * with no tool calls stopped at the step's own output cap (`cut`), or the
 * steps, dollars or time ran out.
 */
export type Stopped =
  "answered" | "done" | "cut" | "steps" | "dollars" | "time";

export type AgentResult = {
  stopped: Stopped;
  /**
   * The model's text, when it answered without calling a tool: the whole
   * answer, or what it wrote before the step's cap cut it off.
   */
  answer?: string;
  /** The done tool's input, as its schema parsed it, when it ran. */
  done?: unknown;
  /** The conversation: the task, then every reply and tool message. */
  messages: ModelMessage[];
  /** The model calls made. */
  steps: number;
  usage: { inputTokens: number; outputTokens: number; dollars: number };
};

export type AgentOptions = {
  /** A model from models.ts, so the run can be priced. */
  model: Exclude<LanguageModel, string>;
  system: string;
  task: string;
  tools: readonly Tool[];
  /** The level of whoever the run is for, which each tool checks. Public when left out. */
  level?: ToolLevel;
  /**
   * The name of the tool that ends the task: one of `tools`. Without one,
   * the run ends when the model answers in text.
   */
  done?: string;
  limits?: Partial<AgentLimits>;
  on?: AgentEvents;
  /**
   * Dollars spent outside this loop that count toward its dollar limit, read
   * before each step, such as what the agents it runs as tools have spent.
   */
  spent?: () => number;
  /**
   * Ends the run as its time limit would, when it aborts: a caller's own
   * deadline, such as that of the agent that runs this one as a tool.
   */
  signal?: AbortSignal;
};

/**
 * Runs a task to its end. Throws only for a mistake in the call, such as a
 * model with no price or a done tool that isn't in `tools`, or when the model
 * call fails for a reason other than the time limit.
 */
export async function runAgent({
  model,
  system,
  task,
  tools,
  level,
  done,
  limits,
  on = {},
  spent = () => 0,
  signal,
}: AgentOptions): Promise<AgentResult> {
  let priced = findModel(model.modelId);
  if (priced === undefined) {
    throw new Error(`No price for model "${model.modelId}" in models.ts.`);
  }
  const doneTool =
    done === undefined ? undefined : tools.find((tool) => tool.name === done);
  if (done !== undefined && doneTool === undefined) {
    throw new Error(`The done tool "${done}" isn't one of the tools.`);
  }
  const limit = { ...defaultLimits, ...limits };

  const toolSet: ToolSet = Object.fromEntries(
    tools.map((definition) => [
      definition.name,
      // Only the JSON Schema, which tells the model the input's shape but
      // checks nothing, and no execute: the loop runs each call itself, so
      // runTool parses the raw input once, defaults and transforms included.
      sdkTool({
        description: definition.description,
        inputSchema: jsonSchema(inputSchema(definition)),
      }),
    ]),
  );

  const messages: ModelMessage[] = [{ role: "user", content: task }];
  const usage = { inputTokens: 0, outputTokens: 0, dollars: 0 };
  // One signal for the whole run: it aborts the model call in flight and
  // tells a running tool to stop. Its timer can fire a moment late, so
  // nothing starts once either it has fired or the deadline has passed. The
  // caller's signal, when it aborts, ends the run the same way.
  const outOfTimeSignal =
    signal === undefined
      ? AbortSignal.timeout(limit.time)
      : AbortSignal.any([AbortSignal.timeout(limit.time), signal]);
  const deadline = Date.now() + limit.time;
  const timeIsUp = () => outOfTimeSignal.aborted || Date.now() >= deadline;
  // What the next call will read, in tokens: the model reports it only
  // after the call, so the dollar cap works from an estimate.
  let nextInput = tokensIn(
    system +
      task +
      JSON.stringify(
        tools.map((definition) => ({
          name: definition.name,
          description: definition.description,
          input: inputSchema(definition),
        })),
      ),
  );
  let steps = 0;
  const end = (stopped: Stopped, rest: Partial<AgentResult> = {}) => ({
    stopped,
    ...rest,
    messages,
    steps,
    usage,
  });

  while (true) {
    if (steps >= limit.steps) return end("steps");
    // What the budget left can pay for once the call has read its input:
    // nothing means the call isn't made.
    const budget = outputBudget(
      priced,
      nextInput,
      limit.dollars - usage.dollars - spent(),
    );
    if (budget === 0) return end("dollars");
    if (timeIsUp()) return end("time");
    const capped = budget < stepOutputTokens;

    let step;
    // The AI SDK retries a request that failed, such as an overloaded API, up
    // to twice. A failed request isn't billed and brings no reply, so `steps`
    // counts the model calls that answered; the time limit still caps retries.
    try {
      step = await generateText({
        model,
        system: cacheMark(system),
        messages: withLastMarked(messages),
        tools: toolSet,
        maxOutputTokens: Math.min(budget, stepOutputTokens),
        abortSignal: outOfTimeSignal,
      });
    } catch (error) {
      if (outOfTimeSignal.aborted) return end("time");
      throw error;
    }
    steps += 1;

    // The model that answered, which the next step's budget is priced for too.
    // A dearer one than the budget was made for can pass the limit, by one step.
    priced = findModel(answeredBy(step, model)) ?? priced;
    const used = {
      model: priced.id,
      inputTokens: step.usage.inputTokens ?? 0,
      outputTokens: step.usage.outputTokens ?? 0,
      cacheReadTokens: step.usage.inputTokenDetails?.cacheReadTokens ?? 0,
      cacheWriteTokens: step.usage.inputTokenDetails?.cacheWriteTokens ?? 0,
    };
    usage.inputTokens += used.inputTokens;
    usage.outputTokens += used.outputTokens;
    usage.dollars += requestCost(priced, used);
    on.spend?.(used);
    // The AI SDK answers an invalid call itself, in a tool message of its
    // own: leave that out, so the step's one tool message is the loop's.
    const replies = step.response.messages.filter(
      ({ role }) => role !== "tool",
    );

    if (capped && step.finishReason === "length") {
      // Cut at what the budget could pay for: keep the words, but not the
      // tool calls, which won't run and would leave calls with no results.
      messages.push(...replies.flatMap(withoutToolCalls));
      return end("dollars");
    }
    messages.push(...replies);

    if (step.toolCalls.length === 0) {
      // A reply cut at the step's own cap may stop mid-sentence: keep it,
      // but don't pass it off as a finished answer. A cut step with tool
      // calls goes on: the calls that came through whole still run.
      // A blank reply says why the model stopped instead of passing as one.
      const answer =
        step.text.trim() === ""
          ? `The model returned no answer (it stopped: ${step.finishReason}).`
          : step.text;
      return end(step.finishReason === "length" ? "cut" : "answered", {
        answer,
      });
    }
    if (step.text.trim() !== "") on.thought?.(step.text);

    let finished: { input: unknown } | undefined;
    const results = [];
    for (const call of step.toolCalls) {
      const ran: AgentToolCall = {
        id: call.toolCallId,
        ...(await runBefore(
          outOfTimeSignal,
          timeIsUp,
          () =>
            runTool(tools, call.toolName, call.input, {
              signal: outOfTimeSignal,
              level,
            }),
          call.toolName,
          call.input,
        )),
      };
      on.tool?.(ran);
      results.push({
        type: "tool-result" as const,
        toolCallId: ran.id,
        toolName: ran.name,
        output: ran.failed
          ? { type: "error-text" as const, value: ran.result }
          : { type: "text" as const, value: ran.result },
      });
      if (doneTool !== undefined && ran.name === done && !ran.failed) {
        // The raw input runTool parsed, parsed the same way: with the
        // schema's defaults and transforms, as the tool ran with it.
        finished ??= { input: doneTool.input.parse(ran.input) };
      }
    }
    messages.push({ role: "tool", content: results });
    nextInput =
      used.inputTokens +
      used.outputTokens +
      tokensIn(results.map(({ output }) => output.value).join(""));

    if (finished !== undefined) return end("done", { done: finished.input });
  }
}

/** What a call that the time limit cut off, or never let start, tells the model. */
export const outOfTime = "The run ran out of time before this tool finished.";

/**
 * Waits for a tool until the time signal fires. A tool still running then,
 * or a call reached after it, comes back as a failed call, so a tool that
 * ignores the signal can't hold the run past its time limit.
 */
async function runBefore(
  outOfTimeSignal: AbortSignal,
  timeIsUp: () => boolean,
  running: () => Promise<ToolCall>,
  name: string,
  input: unknown,
): Promise<ToolCall> {
  const timedOut: ToolCall = { name, input, result: outOfTime, failed: true };
  if (timeIsUp()) return timedOut;
  let stop = () => {};
  try {
    return await Promise.race([
      running(),
      new Promise<ToolCall>((resolve) => {
        stop = () => resolve(timedOut);
        outOfTimeSignal.addEventListener("abort", stop, { once: true });
      }),
    ]);
  } finally {
    outOfTimeSignal.removeEventListener("abort", stop);
  }
}

/**
 * A tool's input as JSON Schema, for the model: the input side, what the
 * model sends before the schema's defaults and transforms apply, which
 * toolSchema can't express for a schema that transforms.
 */
function inputSchema(definition: Tool): JSONSchema7 {
  // The $schema key names the draft: the APIs don't need it.
  const schema: Record<string, unknown> = z.toJSONSchema(definition.input, {
    io: "input",
  });
  delete schema.$schema;
  return { ...schema, type: "object" } as JSONSchema7;
}

/** Roughly how many tokens a text is: about 4 characters each in English. */
function tokensIn(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * How many tokens a call may write with the dollars left, after paying for
 * the tokens it reads: 0 when it can't pay for those, no cap on a free model.
 * Every token it reads is priced as a cache write, the highest price: the
 * last answer's cache reads say nothing about what the next call will find.
 */
function outputBudget(model: Model, input: number, dollars: number): number {
  const read = requestCost(model, {
    inputTokens: input,
    outputTokens: 0,
    cacheWriteTokens: input,
  });
  const left = dollars - read;
  if (left <= 0) return 0;
  const price =
    model.longPrompt !== undefined && input > model.longPrompt.over
      ? model.longPrompt.price
      : model.price;
  if (price.output === 0) return Number.POSITIVE_INFINITY;
  return Math.floor((left * 1_000_000) / price.output);
}

const ephemeral = { anthropic: { cacheControl: { type: "ephemeral" } } };

/** The system prompt marked for Anthropic's cache, which also covers the tools before it. */
function cacheMark(text: string): SystemModelMessage {
  return { role: "system", content: text, providerOptions: ephemeral };
}

/** A copy of the conversation with only its latest message marked, so the run's own messages stay unmarked. */
function withLastMarked(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((message, index) =>
    index === messages.length - 1
      ? { ...message, providerOptions: ephemeral }
      : message,
  );
}

/** A reply without its tool calls, or nothing when that leaves it empty. */
function withoutToolCalls(message: ModelMessage): ModelMessage[] {
  if (message.role !== "assistant" || typeof message.content === "string") {
    return [message];
  }
  const content = message.content.filter(({ type }) => type !== "tool-call");
  return content.length === 0 ? [] : [{ ...message, content }];
}
