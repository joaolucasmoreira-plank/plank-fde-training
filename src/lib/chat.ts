import "server-only";

// The web chat: the chat task's model through the AI SDK, with the same tools
// the terminal uses, streamed as a UI message stream, the format the AI SDK's
// useChat reads. /api/chat checks the request and calls this; the terminal
// keeps its own loop in providers.ts. Never Qwen, which runs on this machine,
// where the deployed app can't reach it.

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
  type TextStreamPart,
  type ToolSet,
  type UIMessage,
} from "ai";

import { modelUnreachable } from "./chat-view.ts";
import { customer } from "./customer.ts";
import type { Exchange } from "./memory.ts";
import { maxRounds } from "./providers.ts";
import type { Prompt } from "./prompts.ts";
import { modelFor } from "./routing.ts";
import type { Tool } from "./tool.ts";
import {
  allowLinks,
  customerTools,
  limitLinks,
  linksIn,
  searchLinks,
} from "./tools.ts";

const searchName = "web_search";
import { withTrace } from "./tracing.ts";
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

/** What a refusal says when the model gives no words of its own. */
export const refused = `${customer.assistant} can't help with that.`;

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
  for (const message of conversation) {
    for (const part of message.parts) {
      if (message.role === "user" && part.type === "text") {
        allowLinks(allowed, linksIn(part.text));
      }
      // The browser sends the history, so a signed-in person could forge a
      // search result here. They gain nothing: they could type the link
      // instead. A page can't add a part, only a real web_search call does.
      if (
        part.type === `tool-${searchName}` &&
        part.state === "output-available"
      ) {
        allowLinks(allowed, searchLinks(part.output));
      }
    }
  }

  return Object.fromEntries(
    limitLinks(tools, allowed).map((definition) => [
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
  /** Defaults to the chat task's model. */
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
  model = modelFor("chat"),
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
      stream: result.stream.pipeThrough(wordedRefusals()),
      // A tool's own error goes to the model and the client as it is, and
      // the model can answer after it; onError only sees the model's, which
      // may name the API or the account. (With an onError, the SDK would
      // otherwise send tool errors through it too.)
      redactToolErrors: false,
      onError: (error) => {
        failed = true;
        log("The chat's model failed:", error);
        return modelUnreachable(customer.assistant);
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

/**
 * Gives a refusal with no words some. A refusal is the model's answer, not a
 * failure, so it comes as text, and no other model is asked.
 */
function wordedRefusals() {
  let worded = false;
  return new TransformStream<TextStreamPart<ToolSet>, TextStreamPart<ToolSet>>({
    transform(part, controller) {
      if (part.type === "start-step") worded = false;
      if (part.type === "text-delta" && part.text.trim()) worded = true;
      if (
        part.type === "finish-step" &&
        part.finishReason === "content-filter" &&
        !worded
      ) {
        const id = "refusal";
        controller.enqueue({ type: "text-start", id });
        controller.enqueue({ type: "text-delta", id, text: refused });
        controller.enqueue({ type: "text-end", id });
      }
      controller.enqueue(part);
    },
  });
}

/** A message's text, its text parts joined, without tool calls or reasoning. */
function textOf(message: UIMessage | undefined): string {
  return (message?.parts ?? [])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}
