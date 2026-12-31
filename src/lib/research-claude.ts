// The shared research agent (research-agent.ts) on the Claude Agent SDK. The
// SDK runs the loop, in Claude Code as a separate process, so this runs in the
// terminal, never in the deployed app. What's here is the tools, the limits
// and what is counted. Node runs this file outside Next.js, so it imports by
// relative path.

import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";

import {
  createSdkMcpServer,
  query,
  tool as sdkTool,
  type SDKMessage,
  type SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";

import {
  maxModelCalls,
  maxRunTime,
  newNotebook,
  researchModel,
  researchPrompt,
  researchResult,
  researchTools,
  terminal,
  tooLong,
  type CallUsage,
  type ResearchResult,
} from "./research-agent.ts";
import { startTrace, withTrace } from "./tracing.ts";

const server = "research";
const prefix = `mcp__${server}__`;
const plain = (name: string) => name.replace(prefix, "");

/** The parts of the API's usage that count here. */
type ApiUsage = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

/** The API counts the cached tokens apart from the rest of the prompt. */
function usageOf(usage: ApiUsage): CallUsage {
  const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
  return {
    inputTokens: (usage.input_tokens ?? 0) + cacheReadTokens + cacheWriteTokens,
    outputTokens: usage.output_tokens ?? 0,
    cacheReadTokens,
    cacheWriteTokens,
  };
}

export type ClaudeResult = ResearchResult & {
  /** Every tool call the SDK was about to run, as its hook saw them. */
  hookLog: { name: string; input: unknown }[];
};

/**
 * Runs the research agent on a question. A run that reaches the limit of model
 * calls gives a result with no report; any other failure throws.
 */
export function researchOnClaude(question: string): Promise<ClaudeResult> {
  return withTrace(
    { name: "research-claude", prompt: "workbot/research-claude@2" },
    () => run(question),
  );
}

async function run(question: string): Promise<ClaudeResult> {
  const start = performance.now();
  const notebook = newNotebook();
  const tools = researchTools(notebook);
  const hookLog: ClaudeResult["hookLog"] = [];
  const calls: CallUsage[] = [];
  // The calls the model asked for, and the ids of those that reached a tool.
  const asked = new Map<string, { name: string; input: unknown }>();
  const reached = new Set<unknown>();

  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), maxRunTime);
  // Saves the call under way. Unset between an answer and the next call.
  let saveTrace: ReturnType<typeof startTrace> | undefined =
    startTrace(researchModel);
  let usage: ApiUsage = {};
  let answered = false;
  let limited = false;
  let claude: ChildProcess | undefined;
  let result: SDKResultMessage | undefined;

  const hear = async (message: SDKMessage) => {
    if (message.type === "system" && message.subtype === "init") {
      saveTrace = startTrace(researchModel);
    } else if (message.type === "stream_event") {
      // Only these events count a call's tokens in full.
      const { event } = message;
      if (event.type === "message_start") {
        saveTrace ??= startTrace(researchModel);
        usage = { ...event.message.usage };
        answered = false;
      } else if (event.type === "message_delta") {
        // The last event with usage: the answer is whole.
        answered = true;
        for (const [key, value] of Object.entries(event.usage)) {
          if (value !== null) Object.assign(usage, { [key]: value });
        }
        const call = usageOf(usage);
        calls.push(call);
        // maxTurns doesn't count the calls the SDK adds by itself, such as one
        // right after an empty answer. So a 12th call that uses tools ends the
        // run in the PostToolBatch hook, and one that doesn't ends it here. The
        // SDK asks again within milliseconds, with no hook in between, so a
        // 13th request may still go out: killing the process cuts it off.
        if (
          calls.length > maxModelCalls ||
          (calls.length === maxModelCalls &&
            event.delta.stop_reason !== "tool_use")
        ) {
          limited = true;
          claude?.kill("SIGKILL");
        }
        await saveTrace?.({
          tokens: {
            input: call.inputTokens,
            output: call.outputTokens,
            cacheRead: call.cacheReadTokens,
            cacheWrite: call.cacheWriteTokens,
          },
        });
        saveTrace = undefined;
      } else if (event.type === "message_stop" && !answered) {
        // Cut off midway: the SDK closes the stream, then tries again.
        await saveTrace?.({ error: new Error("The answer was cut off.") });
        saveTrace = startTrace(researchModel);
      }
    } else if (message.type === "assistant") {
      for (const block of message.message.content) {
        if (block.type === "tool_use") {
          asked.set(block.id, { name: plain(block.name), input: block.input });
        }
      }
    } else if (message.type === "user") {
      const { content } = message.message;
      for (const block of typeof content === "string" ? [] : content) {
        // Refused by the SDK, such as an unknown tool or invalid input: the
        // shared tools log only the calls that reach them.
        if (
          block.type === "tool_result" &&
          block.is_error &&
          !reached.has(block.tool_use_id)
        ) {
          notebook.toolCalls.push({
            ...(asked.get(block.tool_use_id) ?? { name: "unknown", input: {} }),
            result:
              typeof block.content === "string"
                ? block.content
                : JSON.stringify(block.content),
            failed: true,
          });
        }
      }
      // The next model call starts once the last result is in.
      saveTrace = startTrace(researchModel);
    } else if (message.type === "result") {
      result = message;
    }
  };

  try {
    for await (const message of query({
      prompt: question,
      options: {
        model: researchModel,
        systemPrompt: researchPrompt,
        mcpServers: {
          [server]: createSdkMcpServer({
            name: server,
            // Waits for the tools to be there before the first model call.
            alwaysLoad: true,
            tools: tools.map((definition) =>
              sdkTool(
                definition.name,
                definition.description,
                definition.input.shape,
                async (input, extra) => {
                  reached.add(toolUseId(extra));
                  try {
                    const text = await definition.run(input, terminal);
                    return { content: [{ type: "text", text }] };
                  } catch (error) {
                    const text = (error as Error).message;
                    return { content: [{ type: "text", text }], isError: true };
                  }
                },
              ),
            ),
          }),
        },
        // Only the shared tools and prompt: no built-in tool, and none of this
        // repository's or this machine's settings, CLAUDE.md files or memory.
        tools: [],
        allowedTools: tools.map(({ name }) => prefix + name),
        permissionMode: "dontAsk",
        settingSources: [],
        settings: {
          autoMemoryEnabled: false,
          // On, it adds a placeholder tool of its own to the list.
          env: { ENABLE_TOOL_SEARCH: "false" },
        },
        strictMcpConfig: true,
        // The SDK tells the model which folder it runs in: not the person's.
        cwd: tmpdir(),
        persistSession: false,
        // Without a title, the SDK makes a model call of its own to write one.
        title: "Research",
        maxTurns: maxModelCalls,
        includePartialMessages: true,
        abortController,
        settingsDelivery: "initialize",
        // As the SDK would start it, but kept, since the SDK's own ways to stop
        // it leave it 2 seconds, enough for another whole call.
        spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
          const child = spawn(command, args, {
            cwd,
            env: env as NodeJS.ProcessEnv,
            signal,
            stdio: ["pipe", "pipe", "ignore"],
          });
          claude = child;
          return child;
        },
        hooks: {
          PreToolUse: [
            {
              hooks: [
                async (input) => {
                  if (input.hook_event_name === "PreToolUse") {
                    hookLog.push({
                      name: plain(input.tool_name),
                      input: input.tool_input,
                    });
                  }
                  return {};
                },
              ],
            },
          ],
          // Runs once a call's tools have all answered, before the next call.
          PostToolBatch: [
            {
              hooks: [async () => ({ continue: calls.length < maxModelCalls })],
            },
          ],
        },
      },
    })) {
      await hear(message);
      if (limited) break;
    }
  } catch (error) {
    // The SDK throws after a result that says it reached the limit.
    if (result?.subtype !== "error_max_turns") {
      const reason = abortController.signal.aborted ? tooLong() : error;
      await saveTrace?.({ error: reason });
      throw reason;
    }
  } finally {
    clearTimeout(timer);
  }
  if (result?.subtype === "success" && result.is_error) {
    const error = new Error(result.result);
    await saveTrace?.({ error });
    throw error;
  }
  return {
    ...researchResult(notebook, calls, Math.round(performance.now() - start)),
    hookLog,
  };
}

/** The id of the call a tool is running for, which the SDK passes in `_meta`. */
function toolUseId(extra: unknown): unknown {
  return (extra as { _meta?: Record<string, unknown> })._meta?.[
    "claudecode/toolUseId"
  ];
}
