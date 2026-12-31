// The shared research agent (research-agent.ts) on LangGraph.js, as a graph
// of 4 steps: plan decides what to look up, research asks the model what to
// do next, tools runs what it asked for, and write writes the report.
// research and tools repeat until the model asks for no more tools, or only
// one model call is left, which is kept for the report. LangGraph saves the
// state after every step, so a run that was killed continues from the last
// one. The model is called through the AI SDK, so calls are traced as
// everywhere else. Node runs this file outside Next.js, so it imports by
// relative path.

import {
  END,
  START,
  StateGraph,
  type BaseCheckpointSaver,
} from "@langchain/langgraph";
import { registry } from "@langchain/langgraph/zod";
import {
  generateText,
  jsonSchema,
  modelMessageSchema,
  tool as sdkTool,
  type LanguageModel,
  type ModelMessage,
  type ToolChoice,
} from "ai";
import { z } from "zod";

import {
  maxModelCalls,
  newNotebook,
  questionOn,
  researchPrompt,
  researchQuestions,
  researchResult,
  researchTools,
  terminal,
  type CallUsage,
  type Notebook,
  type ResearchResult,
  type ResearchTopic,
} from "./research-agent.ts";
import { runTool, toolSchema, type Tool } from "./tool.ts";
import { withTrace } from "./tracing.ts";

type Model = Exclude<LanguageModel, string>;

/** The longest one model call may take. */
const callTime = 120_000;

// The graph's own words: everything else the model reads is shared.
const planMessage =
  "Before you start, plan: list in a few lines what to look up. Don't call a tool or answer yet.";
const goMessage =
  "Carry out the plan. Once every claim you need is saved, stop calling tools. Don't call write_report yet: you'll be asked for the report in a step of its own.";
const writeMessage =
  "Write the report now with write_report, from the findings you saved.";

/** Reducers: how LangGraph merges what a step returns into the saved state. */
const append = {
  reducer: { fn: <T>(saved: T[], added: T[]) => [...saved, ...added] },
  default: () => [],
};
const add = {
  reducer: { fn: (saved: number, added: number) => saved + added },
  default: () => 0,
};

// The schema types its input as unknown, and LangGraph takes the field's type from it.
const message = modelMessageSchema as z.ZodType<ModelMessage, ModelMessage>;

/**
 * What LangGraph saves after each step: all that the next step and the result
 * need. A step returns only what it adds to a field with a reducer. In the
 * others, such as the notebook, what it returns replaces what was there.
 */
const State = z.object({
  topic: z.enum(researchQuestions.map(({ topic }) => topic)),
  messages: z.array(message).register(registry, append),
  notebook: z
    .object({
      read: z.set(z.string()),
      findings: z.array(z.object({ claim: z.string(), source: z.string() })),
      report: z.string().optional(),
      toolCalls: z.array(
        z.object({
          name: z.string(),
          input: z.unknown(),
          result: z.string(),
          failed: z.boolean(),
        }),
      ),
    })
    .default(newNotebook),
  /** The usage of each model call that answered. */
  calls: z
    .array(
      z.object({
        inputTokens: z.number(),
        outputTokens: z.number(),
        cacheReadTokens: z.number(),
        cacheWriteTokens: z.number(),
      }),
    )
    .register(registry, append),
  /** The time spent in steps, without the wait between a kill and a resume. */
  milliseconds: z.number().register(registry, add),
});
type State = z.output<typeof State>;

const user = (content: string): ModelMessage => ({ role: "user", content });

/**
 * The tools as the model sees them, the same in every request: Claude's
 * thinking is tied to the tools it had, and the API refuses it back with
 * others. They have no execute: the graph runs each call itself, so an unknown
 * tool or invalid input is a failed call the model and the result both see.
 */
const offered = Object.fromEntries(
  researchTools(newNotebook()).map((definition) => [
    definition.name,
    sdkTool({
      description: definition.description,
      inputSchema: jsonSchema(toolSchema(definition)),
    }),
  ]),
);

/** Asks the model once. `toolChoice` says which tools it may call in this step. */
async function ask(
  model: Model,
  messages: ModelMessage[],
  toolChoice: ToolChoice<typeof offered>,
) {
  const reply = await withTrace(
    { name: "research-langgraph", prompt: "workbot/research-langgraph@2" },
    () =>
      generateText({
        model,
        system: researchPrompt,
        messages,
        tools: offered,
        toolChoice,
        maxOutputTokens: 16_000,
        abortSignal: AbortSignal.timeout(callTime),
      }),
  );
  const usage: CallUsage = {
    inputTokens: reply.usage.inputTokens ?? 0,
    outputTokens: reply.usage.outputTokens ?? 0,
    cacheReadTokens: reply.usage.inputTokenDetails.cacheReadTokens ?? 0,
    cacheWriteTokens: reply.usage.inputTokenDetails.cacheWriteTokens ?? 0,
  };
  return {
    usage,
    // The AI SDK answers an invalid call itself, in a tool message: the graph
    // answers it instead. The API refuses a message with nothing in it.
    messages: reply.response.messages.filter(
      ({ role, content }) => role !== "tool" && content.length > 0,
    ),
    toolCalls: reply.toolCalls,
  };
}

/** The tool calls in the last message, when it's the assistant's. */
function pendingCalls(messages: readonly ModelMessage[]) {
  const last = messages.at(-1);
  return last?.role === "assistant" && typeof last.content !== "string"
    ? last.content.filter((part) => part.type === "tool-call")
    : [];
}

/** Runs tool calls in order, so a finding can cite a document read just before it. */
async function runCalls(
  notebook: Notebook,
  tools: readonly Tool[],
  calls: readonly { toolCallId: string; toolName: string; input: unknown }[],
): Promise<ModelMessage> {
  const content = [];
  for (const { toolCallId, toolName, input } of calls) {
    const ran = await runTool(tools, toolName, input, terminal);
    // The shared tools log their own calls. This one reached none of them.
    if (!tools.some(({ name }) => name === toolName)) {
      notebook.toolCalls.push(ran);
    }
    content.push({
      type: "tool-result" as const,
      toolCallId,
      toolName,
      output: {
        type: ran.failed ? ("error-text" as const) : ("text" as const),
        value: ran.result,
      },
    });
  }
  return { role: "tool", content };
}

/** The shared tools, split between the steps: write_report runs only in write. */
function toolsFor(notebook: Notebook) {
  const tools = researchTools(notebook);
  return {
    research: tools.filter(({ name }) => name !== "write_report"),
    write: tools.filter(({ name }) => name === "write_report"),
  };
}

/** A step that also returns the time it took. */
const timed =
  (step: (state: State) => Promise<Partial<State>>) => async (state: State) => {
    const start = performance.now();
    const update = await step(state);
    return { ...update, milliseconds: performance.now() - start };
  };

/** Without a finding, write_report would be refused, so the run just ends. */
const writeOrEnd = ({ notebook }: State) =>
  notebook.findings.length === 0 ? END : "write";

function researchGraph(model: Model, saver: BaseCheckpointSaver) {
  return new StateGraph(State)
    .addNode(
      "plan",
      timed(async ({ topic }) => {
        const asked = user(`${questionOn(topic)}\n\n${planMessage}`);
        const plan = await ask(model, [asked], "none");
        return {
          // The API takes no request that ends with the assistant's turn.
          messages: [asked, ...plan.messages, user(goMessage)],
          calls: [plan.usage],
        };
      }),
    )
    .addNode(
      "research",
      timed(async ({ messages }) => {
        const reply = await ask(model, messages, "auto");
        return { messages: reply.messages, calls: [reply.usage] };
      }),
    )
    .addNode(
      "tools",
      timed(async ({ messages, notebook: saved }) => {
        // A copy: a step that fails must leave the state as it was.
        const notebook = structuredClone(saved);
        const results = await runCalls(
          notebook,
          toolsFor(notebook).research,
          pendingCalls(messages),
        );
        return { messages: [results], notebook };
      }),
    )
    .addNode(
      "write",
      timed(async ({ messages, notebook: saved }) => {
        const notebook = structuredClone(saved);
        const { write } = toolsFor(notebook);
        const reply = await ask(model, [...messages, user(writeMessage)], {
          type: "tool",
          toolName: "write_report",
        });
        await runCalls(notebook, write, reply.toolCalls);
        return { notebook, calls: [reply.usage] };
      }),
    )
    .addEdge(START, "plan")
    .addEdge("plan", "research")
    .addConditionalEdges(
      "research",
      (state) =>
        pendingCalls(state.messages).length > 0 ? "tools" : writeOrEnd(state),
      ["tools", "write", END],
    )
    .addConditionalEdges(
      "tools",
      (state) =>
        state.calls.length < maxModelCalls - 1 ? "research" : writeOrEnd(state),
      ["research", "write", END],
    )
    .addEdge("write", END)
    .compile({ checkpointer: saver });
}

export type LangGraphRun = {
  topic: ResearchTopic;
  /** The id the run is saved under. */
  thread: string;
  /** Continues the run saved under `thread`, instead of starting one there. */
  resume?: boolean;
  /** A model from models.ts, through the AI SDK (see aiModel). */
  model: Model;
  saver: BaseCheckpointSaver;
};

/**
 * Runs the research agent on a topic's question, or continues a saved run. A
 * run that had already finished gives its result with no model call. Throws
 * when a step fails: the steps before it stay saved.
 */
export async function researchOnLangGraph({
  topic,
  thread,
  resume = false,
  model,
  saver,
}: LangGraphRun): Promise<ResearchResult> {
  const graph = researchGraph(model, saver);
  const config = {
    configurable: { thread_id: thread },
    // Saved before the next step starts, so a kill loses only the step it hit.
    durability: "sync" as const,
    // Each model call is up to 2 steps. maxModelCalls ends a run, not this.
    recursionLimit: maxModelCalls * 2 + 1,
  };
  if (resume) {
    const saved = (await saver.getTuple(config))?.checkpoint.channel_values;
    if (saved === undefined) {
      throw new Error(
        `There is no saved run "${thread}". Leave out --thread to start one.`,
      );
    }
    // Killed as it started, a run holds only its input, not yet in the state.
    const on = State.shape.topic.parse(
      saved.topic ?? (saved[START] as Partial<State> | undefined)?.topic,
    );
    if (on !== topic) {
      throw new Error(
        `The run "${thread}" is on the topic ${on}, not ${topic}.`,
      );
    }
    const { values, tasks } = await graph.getState(config);
    // Not `next`, which leaves out a step that ran but whose checkpoint was
    // never saved: that run looks finished, and isn't.
    if (tasks.length === 0) return resultOf(values);
  }
  return resultOf(await graph.invoke(resume ? null : { topic }, config));
}

/** The result of a finished run, from its saved state, which is checked first. */
function resultOf(values: unknown): ResearchResult {
  const { notebook, calls, milliseconds } = State.parse(values);
  return researchResult(notebook, calls, Math.round(milliseconds));
}
