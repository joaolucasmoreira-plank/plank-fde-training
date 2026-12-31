// The shared research agent (research-agent.ts) on the OpenAI Agents SDK, as
// 2 agents: a Researcher that searches, reads and saves findings, and a Writer
// it hands off to, the only one that can write the report. Both run on Claude,
// through the AI SDK. Before either calls a model, a guardrail in code refuses
// a question outside the remit. Node runs this file outside Next.js, so it
// imports by relative path.

import {
  Agent,
  handoff,
  MaxTurnsExceededError,
  Runner,
  tool as sdkTool,
  type InputGuardrail,
  type RunItem,
} from "@openai/agents";
import { aisdk } from "@openai/agents-extensions/ai-sdk";
import { wrapLanguageModel } from "ai";

import {
  maxModelCalls,
  maxRunTime,
  newNotebook,
  researchPrompt,
  researchResult,
  researchTools,
  terminal,
  tooLong,
  type CallUsage,
  type Notebook,
  type ResearchResult,
} from "./research-agent.ts";
import { toolSchema, type Tool } from "./tool.ts";
import { withTrace } from "./tracing.ts";

type Model = Parameters<typeof wrapLanguageModel>[0]["model"];

/** What the agent answers about. A question must name at least one. */
export const subjects = [
  "vendor",
  "supplier",
  "refund",
  "invoice",
  "order",
  "payment",
  "purchase",
  "contract",
  "expense",
  "laptop",
  "software",
  "account",
  "password",
  "security",
  "incident",
  "data",
  "leave",
  "holiday",
  "benefit",
  "payroll",
] as const;

const named = new RegExp(`\\b(${subjects.join("|")})s?\\b`, "i");

/** Whether a question names a subject, as a whole word, singular or plural. */
export const inRemit = (question: string): boolean => named.test(question);

// The agents' own words: everything else the model reads is shared.
const researcherPrompt = `${researchPrompt}

You are the Researcher. A Writer writes the report, so you have no write_report. Once every claim you need is saved, hand off to the Writer, in a turn of its own.`;
const writerPrompt = `${researchPrompt}

You are the Writer. The Researcher has saved the findings above. Write the report from them now, with write_report.`;

const unknownTool = (name: string) => `There is no tool named "${name}" here.`;

/**
 * `model`, counting each call that answers, and logging each tool call to a
 * tool it wasn't offered: the SDK refuses those itself, so they never reach
 * the shared tools, which log the rest.
 */
function counted(model: Model, calls: CallUsage[], notebook: Notebook) {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: async ({ doGenerate, params }) => {
        const reply = await doGenerate();
        const { inputTokens, outputTokens } = reply.usage;
        calls.push({
          inputTokens: inputTokens.total ?? 0,
          outputTokens: outputTokens.total ?? 0,
          cacheReadTokens: inputTokens.cacheRead ?? 0,
          cacheWriteTokens: inputTokens.cacheWrite ?? 0,
        });
        const offered = new Set(params.tools?.map(({ name }) => name));
        for (const part of reply.content) {
          if (part.type === "tool-call" && !offered.has(part.toolName)) {
            notebook.toolCalls.push({
              name: part.toolName,
              input: part.input,
              result: unknownTool(part.toolName),
              failed: true,
            });
          }
        }
        return reply;
      },
    },
  });
}

/** A shared tool as the SDK calls it. The tool checks its own input, and logs it. */
const toSdkTool = (definition: Tool) =>
  sdkTool({
    name: definition.name,
    description: definition.description,
    parameters: toolSchema(definition) as never,
    strict: false,
    execute: (input) => definition.run(input, terminal),
    errorFunction: (_context, error) =>
      error instanceof Error ? error.message : String(error),
  });

const withoutThinking = (items: RunItem[]) =>
  items.filter(({ type }) => type !== "reasoning_item");

/**
 * Runs the research agent on a question, with a model from models.ts, through
 * the AI SDK (see aiModel). Throws the guardrail's error on a question
 * outside the remit, before any model call. A run that reaches the limit of
 * model calls gives a result with no report; any other failure throws.
 */
export async function researchOnOpenAI(
  question: string,
  model: Model,
): Promise<ResearchResult> {
  const start = performance.now();
  const notebook = newNotebook();
  const calls: CallUsage[] = [];
  const tools = researchTools(notebook);
  const isReport = ({ name }: Tool) => name === "write_report";
  const shared = {
    model: aisdk(counted(model, calls, notebook)),
    modelSettings: { maxTokens: 16_000 },
  };

  const writer = new Agent({
    ...shared,
    name: "Writer",
    handoffDescription: "Writes the report from the saved findings.",
    instructions: writerPrompt,
    tools: tools.filter(isReport).map(toSdkTool),
  });
  const remit: InputGuardrail = {
    name: "remit",
    // Finishes before the first model call, instead of running beside it.
    runInParallel: false,
    execute: async () => ({
      tripwireTriggered: !inRemit(question),
      outputInfo: "The question names none of the agent's subjects.",
    }),
  };
  const researcher = new Agent({
    ...shared,
    name: "Researcher",
    instructions: researcherPrompt,
    tools: tools.filter((tool) => !isReport(tool)).map(toSdkTool),
    inputGuardrails: [remit],
    handoffs: [
      handoff(writer, {
        // Claude's thinking is tied to the prompt and tools it had, and the
        // API refuses it back with the Writer's.
        inputFilter: (input) => ({
          ...input,
          preHandoffItems: withoutThinking(input.preHandoffItems),
          newItems: withoutThinking(input.newItems),
        }),
      }),
    ],
  });

  // Off: the SDK would otherwise send each run to OpenAI.
  const runner = new Runner({ tracingDisabled: true });
  const signal = AbortSignal.timeout(maxRunTime);
  try {
    await withTrace(
      { name: "research-openai", prompt: "workbot/research-openai@2" },
      () =>
        runner.run(researcher, question, {
          // One count for both agents, the handoff's call included.
          maxTurns: maxModelCalls,
          signal,
          toolNotFoundBehavior: "return_error_to_model",
          toolErrorFormatter: ({ kind, toolName }) =>
            kind === "tool_not_found" ? unknownTool(toolName) : undefined,
        }),
    );
  } catch (error) {
    if (signal.aborted) throw tooLong();
    if (!(error instanceof MaxTurnsExceededError)) throw error;
  }
  return researchResult(notebook, calls, Math.round(performance.now() - start));
}
