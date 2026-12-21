import "server-only";

// The web chat: Claude through the AI SDK, with the same tools the terminal
// uses, streamed as a UI message stream, the format the AI SDK's useChat reads.
// /api/chat checks the request and calls this; the terminal keeps its own
// loop in providers.ts. Anthropic only: Qwen runs on this machine, which the
// deployed app can't reach.

import { createAnthropic } from "@ai-sdk/anthropic";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  pruneMessages,
  safeValidateUIMessages,
  streamText,
  toUIMessageStream,
  tool,
  type LanguageModel,
  type SystemModelMessage,
  type ToolSet,
  type UIMessage,
} from "ai";

import { config } from "./config.ts";
import type { Exchange } from "./memory.ts";
import { anthropicModels } from "./models.ts";
import { maxRounds } from "./providers.ts";
import type { Prompt } from "./prompts.ts";
import type { Tool } from "./tool.ts";
import {
  customerTools,
  limitedReadUrl,
  linksIn,
  readUrl,
  sameLink,
} from "./tools.ts";
import { traced, withTrace } from "./tracing.ts";
import type { Issue } from "./json-body.ts";

/**
 * The most tokens each request to the model may write. A reply makes up to
 * 8 requests, one per round of tools, so it writes at most 8 times this.
 */
export const maxOutputTokens = 4096;

/**
 * The system prompt as the chat sends it. Caches the tools and this prompt,
 * which come first and are the same on every call.
 */
export function cachedSystem(text: string): SystemModelMessage {
  return {
    role: "system",
    content: text,
    providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
  };
}

/** What the client sees when the model fails partway: the reason stays in the server's log. */
export const modelFailed = "The model didn't answer.";

/**
 * The tools the chat offers, the customer set unless others are passed, from
 * the same definitions as the terminal's: each keeps its description, its
 * input schema and what it runs. A tool that
 * throws hands its error to the model, as in the terminal.
 *
 * read_url reads only links from `conversation`: those in the user's own
 * messages and those web_search found, in earlier replies or this one. Links
 * the model wrote, or that came from a page it read, are refused, so a page
 * can't send the conversation out in a URL of its own. Pass the full checked
 * conversation, not a shortened one, so links in its summed-up middle count.
 */
export function chatTools(
  tools: readonly Tool[] = customerTools(),
  conversation: readonly UIMessage[] = [],
): ToolSet {
  const allowed = new Set<string>();
  const allow = (links: string[]) => {
    for (const link of links) {
      const same = sameLink(link);
      if (same !== undefined) allowed.add(same);
    }
  };
  for (const message of conversation) {
    for (const part of message.parts) {
      if (message.role === "user" && part.type === "text") {
        allow(linksIn(part.text));
      }
      // The browser sends the history, so a signed-in person could forge a
      // search result here. They gain nothing: they could type the link
      // instead. A page can't add a part, only a real web_search call does.
      if (
        part.type === `tool-${searchName}` &&
        part.state === "output-available"
      ) {
        allow(searchLinks(part.output));
      }
    }
  }

  return Object.fromEntries(
    tools
      .map((definition): Tool => {
        if (definition.name === readUrl.name) return limitedReadUrl(allowed);
        if (definition.name !== searchName) return definition;
        return {
          ...definition,
          run: async (input, context) => {
            const results = await definition.run(input, context);
            allow(searchLinks(results));
            return results;
          },
        };
      })
      .map((definition) => [
        definition.name,
        tool({
          description: definition.description,
          inputSchema: definition.input,
          execute: (input, { abortSignal }) =>
            definition.run(input, { signal: abortSignal }),
        }),
      ]),
  );
}

const searchName = "web_search";

/** The URLs in web_search's answer, the JSON list of results it returns. */
function searchLinks(output: unknown): string[] {
  if (typeof output !== "string") return [];
  let results: unknown;
  try {
    results = JSON.parse(output);
  } catch {
    return [];
  }
  if (!Array.isArray(results)) return [];
  return results.flatMap((result: unknown) =>
    typeof result === "object" &&
    result !== null &&
    "url" in result &&
    typeof result.url === "string"
      ? [result.url]
      : [],
  );
}

/** Whether the chat can call Claude: a key that looks like Anthropic's is set. */
export function chatAvailable(apiKey = config.anthropicApiKey): boolean {
  return apiKey?.startsWith("sk-ant-") ?? false;
}

/**
 * A Claude model through the AI SDK's Anthropic adapter: the configured one
 * for replies, or with "small" the provider's smallest (the first in its
 * list), for cheap side work such as picking out what to remember.
 */
export function chatModel(size?: "small"): Exclude<LanguageModel, string> {
  const id = size === "small" ? anthropicModels[0].id : config.chatModel;
  return traced(createAnthropic({ apiKey: config.anthropicApiKey })(id));
}

/**
 * Checks a conversation against the parts the AI SDK knows and the chat's
 * tools' input schemas. Returns the messages, or where and what is wrong,
 * with paths from the request body's `messages`.
 */
export async function checkMessages(
  messages: unknown[],
  tools: ToolSet,
): Promise<
  { ok: true; messages: UIMessage[] } | { ok: false; issues: Issue[] }
> {
  const result = await safeValidateUIMessages({ messages, tools });
  if (result.success) {
    const issues = conversationIssues(result.data);
    return issues.length === 0
      ? { ok: true, messages: result.data }
      : { ok: false, issues };
  }

  const { cause, context } = result.error as {
    cause?: unknown;
    context?: { field?: string };
  };
  // A tool's input or output names the field it failed in, such as
  // messages[0].parts[1].input; the issues' paths start inside it.
  const base: Issue["path"] = context?.field
    ? (context.field.match(/[^.[\]]+/g) ?? []).map((key) =>
        /^\d+$/.test(key) ? Number(key) : key,
      )
    : ["messages"];
  const issues = zodIssues(cause);
  if (issues === undefined) {
    return {
      ok: false,
      issues: [{ path: base, message: "Messages are invalid" }],
    };
  }
  return {
    ok: false,
    issues: issues.map(({ path, message }) => ({
      path: [
        ...base,
        ...path.map((key) => (typeof key === "symbol" ? String(key) : key)),
      ],
      message,
    })),
  };
}

/**
 * What the SDK accepts but this chat can't answer. File parts carry a URL the
 * SDK would download on the server, past read_url's guard against internal
 * addresses, and the chat takes no uploads. The model takes no system
 * messages but ours, a tool call waiting on an approval this chat never gives,
 * or a conversation that doesn't end with text from the user: each would fail
 * after the stream had started. A call the user stopped before its result is
 * fine: streamReply leaves it out of the prompt.
 */
function conversationIssues(messages: UIMessage[]): Issue[] {
  const issues: Issue[] = [];
  messages.forEach((message, m) => {
    if (message.role !== "user" && message.role !== "assistant") {
      issues.push({
        path: ["messages", m, "role"],
        message: "Only user and assistant messages are accepted",
      });
    }
    message.parts.forEach((part, p) => {
      const at = ["messages", m, "parts", p];
      if (
        (part.type === "dynamic-tool" || part.type.startsWith("tool-")) &&
        "state" in part &&
        !finished.has(part.state) &&
        !stopped.has(part.state)
      ) {
        issues.push({
          path: [...at, "state"],
          message: "This tool call has no result",
        });
      }
      if (part.type === "file" || part.type === "reasoning-file") {
        issues.push({ path: [...at, "type"], message: noFiles });
      }
      if (part.type === "steering-message") {
        part.parts.forEach((inner, i) => {
          if (inner.type === "file") {
            issues.push({
              path: [...at, "parts", i, "type"],
              message: noFiles,
            });
          }
        });
      }
    });
  });
  const last = messages.length - 1;
  if (messages[last].role !== "user") {
    issues.push({
      path: ["messages", last, "role"],
      message: "The last message must be the user's",
    });
  } else if (issues.length === 0 && !textOf(messages[last])) {
    issues.push({
      path: ["messages", last, "parts"],
      message: "The last message must include text",
    });
  }
  return issues;
}

const noFiles = "Files aren't accepted";

/** Tool call states that carry a result; any other leaves the model a call it can't answer. */
const finished: ReadonlySet<unknown> = new Set([
  "output-available",
  "output-error",
  "output-denied",
]);

/** Tool call states a stopped reply leaves behind; streamReply drops these calls. */
const stopped: ReadonlySet<unknown> = new Set([
  "input-streaming",
  "input-available",
]);

function zodIssues(
  cause: unknown,
): { path: PropertyKey[]; message: string }[] | undefined {
  if (typeof cause !== "object" || cause === null || !("issues" in cause)) {
    return undefined;
  }
  const { issues } = cause as { issues: unknown };
  return Array.isArray(issues) && issues.length > 0 ? issues : undefined;
}

export type ReplyOptions = {
  messages: UIMessage[];
  tools: ToolSet;
  /** Defaults to the configured Claude model. */
  model?: LanguageModel;
  /** The version of the system prompt this person gets. */
  system: Prompt;
  /** Sent after the system prompt, such as what WorkBot remembers about the person. */
  note?: string;
  /**
   * Called with the last question and the reply once the reply has finished
   * normally, with text. Not for a reply that was stopped or failed.
   */
  onReply?: (exchange: Exchange) => void;
  /** Stops the model when the client goes away. */
  abortSignal?: AbortSignal;
  /** Where a model error is logged. Defaults to console.error. */
  log?: (message: string, error: unknown) => void;
};

/** Streams the model's reply to a checked conversation, as a UI message stream. */
export async function streamReply({
  messages,
  tools,
  model = chatModel(),
  system,
  note,
  onReply,
  abortSignal,
  log = console.error,
}: ReplyOptions): Promise<Response> {
  // A reply stopped mid tool call leaves a call with no result in the
  // history: leave it out, or the model refuses every later turn.
  const converted = await convertToModelMessages(messages, {
    tools,
    ignoreIncompleteToolCalls: true,
  });
  // The model's earlier thinking is signed for the instructions it was written
  // under, and Anthropic refuses it under any others. The note changes them
  // partway through a chat, so send the answers and tool results without it.
  const history = pruneMessages({ messages: converted, reasoning: "all" });
  const result = withTrace({ name: "chat", prompt: system.id }, () =>
    streamText({
      model,
      instructions: [
        // The note changes, so it goes after the cached part.
        cachedSystem(system.text),
        // Anthropic refuses an empty text block.
        ...(note ? [{ role: "system" as const, content: note }] : []),
      ],
      messages: history,
      tools,
      stopWhen: isStepCount(maxRounds),
      maxOutputTokens,
      abortSignal,
    }),
  );

  // An error part leaves the stream's outcome "completed", so note it here.
  let failed = false;
  return createUIMessageStreamResponse({
    headers: { "Cache-Control": "no-store" },
    stream: toUIMessageStream({
      stream: result.stream,
      // A tool's own error goes to the model and the client as it is, and
      // the model can answer after it; onError only sees the model's, which
      // may name the API or the account. (With an onError, the SDK would
      // otherwise send tool errors through it too.)
      redactToolErrors: false,
      onError: (error) => {
        failed = true;
        log("The chat's model failed:", error);
        return modelFailed;
      },
      onEnd: ({ isAborted, isCancelled, outcome, responseMessage }) => {
        if (!onReply || failed || isAborted || isCancelled) return;
        if (outcome.status !== "completed") return;
        const user = textOf(messages.at(-1));
        const assistant = textOf(responseMessage);
        if (user && assistant) onReply({ user, assistant });
      },
    }),
  });
}

/** A message's text, its text parts joined, without tool calls or reasoning. */
function textOf(message: UIMessage | undefined): string {
  return (message?.parts ?? [])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}
