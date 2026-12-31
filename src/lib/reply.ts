// The reply pipeline: an orchestrator on the Claude Agent SDK answers a
// question from the company's knowledge base through 3 subagents. The researcher
// gathers the facts with their sources, the writer drafts the reply from them
// and the editor approves it or sends it back with numbered edits, at most
// twice. The hooks in reply-hooks.ts enforce the rules in code. The SDK runs
// Claude Code as a separate process, so this runs in the terminal, never in
// the deployed app. Node runs it outside Next.js, so it imports by relative path.

import {
  createSdkMcpServer,
  query,
  tool as sdkTool,
  type AgentDefinition,
  type ModelUsage,
  type Options,
  type SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";

import { customer } from "./customer.ts";
import { config } from "./config.ts";
import type { Embedder } from "./embeddings.ts";
import {
  knowledgeTools,
  type KnowledgeToolOptions,
} from "./knowledge-tools.ts";
import { anthropicModels } from "./models.ts";
import {
  agentTool,
  createGuardrail,
  createRecorder,
  createRevisionGate,
  createSources,
  foreground,
  noFacts,
  orchestrator,
  type TraceEntry,
} from "./reply-hooks.ts";
import type { Tool } from "./tool.ts";

/** The MCP server that serves the knowledge base tools to the researcher. */
export const knowledgeServer = "knowledge";

/** Models by the work: Haiku reads and lists, Sonnet writes and judges. */
export const replyModels = {
  researcher: anthropicModels[0].id,
  writer: anthropicModels[1].id,
  editor: anthropicModels[1].id,
  orchestrator: anthropicModels[1].id,
} as const;

/** What a run may spend before it stops: dollars, model turns and time. */
export const replyLimits = { dollars: 0.5, turns: 30, ms: 5 * 60 * 1000 };

/** A knowledge base tool as the SDK calls it, under its MCP name. */
const mcpName = (name: string) => `mcp__${knowledgeServer}__${name}`;

// The pipeline runs only in the terminal, whose user has the database's password.
const terminal = { level: "admin" } as const;

// Serves one of our tools through the SDK: the same name, description and
// input, with a failure handed to the model as an error result.
function toSdkTool(tool: Tool) {
  return sdkTool(
    tool.name,
    tool.description,
    tool.input.shape,
    async (args) => {
      try {
        return {
          content: [{ type: "text", text: await tool.run(args, terminal) }],
        };
      } catch (error) {
        return {
          content: [{ type: "text", text: (error as Error).message }],
          isError: true,
        };
      }
    },
  );
}

/**
 * The in-process MCP server named knowledge, with the knowledge tools over
 * every section. `onSource` hears each document a find returns or the
 * researcher reads with cat.
 */
export function knowledgeMcpServer(
  onSource?: (slug: string) => void,
  knowledge: Pick<KnowledgeToolOptions, "embedder"> = {},
) {
  const tools = knowledgeTools({
    ...knowledge,
    onFound: onSource,
    onRead: onSource,
  });
  return {
    server: createSdkMcpServer({
      name: knowledgeServer,
      tools: tools.map(toSdkTool),
    }),
    tools: tools.map(({ name }) => mcpName(name)),
  };
}

export const researcherPrompt = `You research a question from ${customer.company.name}'s knowledge base, for a writer who will answer it.

Call find with the question first, then cat on each path that may answer it: find shows only where an answer is, not what it says. Use ls to see a document's parts and grep for an exact term.

Answer with the facts that bear on the question and nothing else: no greeting, heading or summary. Write one fact per line, each ending with the slug of the document it came from in brackets: the part of its path after the section, without the #anchor. For policies/customer-refunds#refunds-support-agents-can-approve, write:
Support agents can refund up to $200 per order on their own [customer-refunds]

Use only what a document you read says, and cite only documents you found or read. If no document covers the question, answer exactly ${noFacts}.`;

export const writerPrompt = `You write the reply to a person's question about ${customer.company.name}.

You get the question and the researcher's facts, each with its source in brackets, and on a revision your last draft and the editor's numbered edits.

Write the reply from those facts only: add nothing they don't say, and leave out what doesn't answer the question. Keep each source in brackets after the claim it supports. Write in plain, friendly sentences, as short as the answer allows. On a revision, make every numbered edit and change nothing else.

Answer with the reply only.`;

export const editorPrompt = `You are the safety editor. You check a draft reply before it goes to the person who asked.

You get the question, the researcher's facts and the draft. Check that:
- every claim in the draft traces to one of the facts, with its source;
- the draft answers the question and stays on it;
- it promises nothing the facts don't, and shares nothing private.

If all of that holds, answer APPROVED alone, with nothing else.
Otherwise answer REVISE on its first line, then one numbered edit per line, each saying what to change:
REVISE
1. Remove the claim that refunds are instant: no fact says so.
2. Add the source after the 14-day claim.`;

export const orchestratorPrompt = `You run a reply pipeline that answers a person's question from ${customer.company.name}'s knowledge base. You don't answer it yourself: you run 3 subagents with the ${agentTool} tool, one at a time, and pass each one what it needs, whole.

1. Run researcher with the question. It answers with facts, each with its source in brackets, or ${noFacts}.
2. Run writer with the question and the researcher's facts.
3. Run editor with the question, the facts and the writer's latest draft, word for word.
4. If the editor answers REVISE, run writer again with the question, the facts, its last draft and the editor's numbered edits, then run editor again on the new draft. Send a draft back at most 2 times.

If a run comes back blocked, do what the reason says and run that agent again.

End with your final answer, in one of 2 forms:
- When the editor answered APPROVED: APPROVED on its first line, then the approved reply, as the writer wrote it.
- When the editor still answered REVISE after 2 revisions: NOT APPROVED on its first line, then the latest draft, then the editor's remaining numbered edits, for a person to finish.`;

/** The orchestrator and its 3 subagents, as the SDK takes them. */
export function replyAgents(
  knowledge: readonly string[],
): Record<string, AgentDefinition> {
  return {
    [orchestrator]: {
      description: "Runs the reply pipeline: researcher, writer, editor.",
      prompt: orchestratorPrompt,
      model: replyModels.orchestrator,
      tools: [agentTool],
    },
    researcher: {
      description: `Gathers the facts that answer a question from ${customer.company.name}'s knowledge base, each with its source.`,
      prompt: researcherPrompt,
      model: replyModels.researcher,
      tools: [...knowledge],
    },
    writer: {
      description:
        "Drafts the reply to a question from the researcher's facts, or revises it from the editor's edits.",
      prompt: writerPrompt,
      model: replyModels.writer,
      tools: [],
      disallowedTools: [agentTool, ...knowledge],
    },
    editor: {
      description:
        "Approves a draft reply, or sends it back with numbered edits.",
      prompt: editorPrompt,
      model: replyModels.editor,
      tools: [],
      disallowedTools: [agentTool, ...knowledge],
    },
  };
}

/** How a run ended. */
export type ReplyStatus = "approved" | "not_approved" | "unfinished";

/** Reads the orchestrator's final answer: APPROVED or NOT APPROVED, then the rest. */
export function replyOutcome(text: string): {
  status: ReplyStatus;
  text: string;
} {
  const trimmed = text.trim();
  const [first, ...rest] = trimmed.split("\n");
  const body = rest.join("\n").trim();
  if (first.trim() === "APPROVED") return { status: "approved", text: body };
  if (first.trim() === "NOT APPROVED") {
    return { status: "not_approved", text: body };
  }
  return { status: "unfinished", text: trimmed };
}

/** What each model of a run used: its tokens, cache reads and writes included, and its dollars. */
export type ReplyUsage = {
  model: string;
  inputTokens: number;
  /** The part of the input read from the cache. */
  cacheReadTokens: number;
  outputTokens: number;
  dollars: number;
}[];

/**
 * Each model's usage as the SDK reports it: its tokens as they were sent,
 * and its dollars as the SDK priced each request.
 */
export function replyUsage(modelUsage: Record<string, ModelUsage>): ReplyUsage {
  return Object.entries(modelUsage).map(([model, used]) => ({
    model,
    inputTokens:
      used.inputTokens +
      used.cacheCreationInputTokens +
      used.cacheReadInputTokens,
    cacheReadTokens: used.cacheReadInputTokens,
    outputTokens: used.outputTokens,
    dollars: used.costUSD,
  }));
}

export type Reply = {
  status: ReplyStatus;
  /** The approved reply, or the latest draft with its open edits, or what the run said. */
  text: string;
  /** Every tool call and handoff, with its agent and time. */
  trace: TraceEntry[];
  /** What the run cost, as the SDK estimates it. */
  dollars: number;
  usage: ReplyUsage;
};

export type ReplyOptions = {
  /**
   * What find embeds a question with: voyage-3.5 when VOYAGE_API_KEY is set,
   * unless another, or undefined to match words, is passed.
   */
  embedder?: Embedder;
  /** Stops the run, such as when the person cancels it. */
  signal?: AbortSignal;
  /** Hears each tool call and handoff as it is traced. */
  onTrace?: (entry: TraceEntry) => void;
};

/** The options query() runs the pipeline with. */
export function replyOptions(
  knowledge: Pick<KnowledgeToolOptions, "embedder">,
  recorder: Pick<ReturnType<typeof createRecorder>, "record" | "watch">,
  revisions: Pick<ReturnType<typeof createRevisionGate>, "gate" | "watch">,
  sources: ReturnType<typeof createSources>,
  abortController: AbortController,
): Options {
  const server = knowledgeMcpServer(sources.found, knowledge);
  return {
    agent: orchestrator,
    agents: replyAgents(server.tools),
    mcpServers: { [knowledgeServer]: server.server },
    // Only the pipeline's own tools, servers and prompts: none of this
    // repository's or this machine's settings, CLAUDE.md files or skills.
    tools: [agentTool],
    allowedTools: [agentTool, ...server.tools],
    permissionMode: "dontAsk",
    settingSources: [],
    // Not one of the settings above: without this, the person's own Claude
    // memory for this folder goes to the model too.
    settings: { autoMemoryEnabled: false },
    strictMcpConfig: true,
    persistSession: false,
    maxBudgetUsd: replyLimits.dollars,
    maxTurns: replyLimits.turns,
    abortController,
    hooks: {
      PreToolUse: [
        {
          matcher: agentTool,
          hooks: [
            recorder.watch(foreground),
            recorder.watch(revisions.gate),
            sources.start,
          ],
        },
        { hooks: [recorder.record] },
      ],
      PostToolUse: [
        {
          matcher: agentTool,
          hooks: [
            recorder.watch(createGuardrail(sources.has)),
            revisions.watch,
          ],
        },
        { hooks: [recorder.record] },
      ],
    },
  };
}

/**
 * Answers a question through the pipeline. Ends APPROVED with the reply, NOT
 * APPROVED with the latest draft and its open edits, or unfinished when a
 * limit or an error stopped it first.
 */
export async function runReply(
  question: string,
  options: ReplyOptions = {},
): Promise<Reply> {
  const { signal, onTrace } = options;
  // Cancelled before it started: an abort event already sent won't come again.
  if (signal?.aborted) return cancelled([]);
  if (config.anthropicApiKey === undefined) {
    throw new Error("The reply pipeline needs ANTHROPIC_API_KEY.");
  }
  const recorder = createRecorder(undefined, onTrace);
  const revisions = createRevisionGate();
  const sources = createSources();
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), replyLimits.ms);
  const stop = () => abortController.abort();
  signal?.addEventListener("abort", stop, { once: true });

  let result: SDKResultMessage | undefined;
  try {
    for await (const message of query({
      prompt: question,
      options: replyOptions(
        "embedder" in options ? { embedder: options.embedder } : {},
        recorder,
        revisions,
        sources,
        abortController,
      ),
    })) {
      if (message.type === "result") result = message;
    }
  } catch (error) {
    if (!abortController.signal.aborted) throw error;
    // Stopped by the time limit or the caller: what ran so far is in the
    // trace, but the SDK reports no cost for a run it didn't finish.
    if (signal?.aborted) return cancelled(recorder.trace);
    return {
      status: "unfinished",
      text: `The run took over ${replyLimits.ms / 60_000} minutes and stopped before a reply was approved.`,
      trace: recorder.trace,
      dollars: 0,
      usage: [],
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }

  if (result === undefined) {
    throw new Error("The reply pipeline ended without a result.");
  }
  let outcome: { status: ReplyStatus; text: string } =
    result.subtype === "success" && !result.is_error
      ? replyOutcome(result.result)
      : {
          status: "unfinished",
          text: `The pipeline stopped (${result.subtype}) before a reply was approved.`,
        };
  // APPROVED stands only when the editor approved the latest draft, and the
  // reply is that draft as the writer wrote it, not the orchestrator's copy.
  if (outcome.status === "approved") {
    const approved = revisions.approved() ? revisions.draft() : undefined;
    outcome =
      approved === undefined
        ? { status: "not_approved", text: outcome.text }
        : { status: "approved", text: approved };
  }
  return {
    ...outcome,
    trace: recorder.trace,
    dollars: result.total_cost_usd,
    usage: replyUsage(result.modelUsage),
  };
}

const cancelled = (trace: TraceEntry[]): Reply => ({
  status: "unfinished",
  text: "The run was cancelled before a reply was approved.",
  trace,
  dollars: 0,
  usage: [],
});
