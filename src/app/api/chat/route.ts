import { after } from "next/server";

import { chatTools, checkMessages, streamReply } from "@/lib/chat";
import { apiUser } from "@/lib/api-user";
import { config } from "@/lib/config";
import { compact, contextNote } from "@/lib/context";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { invalid, readJson } from "@/lib/json-body";
import { learnFrom, memoryNote, recall, type Exchange } from "@/lib/memory";
import { promptOf } from "@/lib/prompts";
import { chatReplyLimit, takeRateLimit } from "@/lib/rate-limit";
import { canRun, modelFor } from "@/lib/routing";
import { systemName, systemPrompt } from "@/lib/system-prompt";
import { draftTools } from "@/lib/ticket-drafts";
import { readingTools } from "@/lib/tools";

import {
  PostChatRequest,
  type TooManyChatResponse,
  type UnavailableChatResponse,
} from "./types";
import { withTrace } from "@/lib/tracing";

/**
 * A conversation sends its whole history every time, tool results included,
 * so this leaves room for long chats; anything past it is refused unread.
 */
const MAX_BODY_BYTES = 256 * 1024;

const noStore = { "Cache-Control": "no-store" };

/**
 * The most seconds one reply may stream, tool rounds included, on Vercel. The
 * route sets no `runtime`, so it runs on Node.js, which the SDKs and the
 * database driver need.
 */
export const maxDuration = 60;

export async function POST(request: Request) {
  // Each reply costs money, so only signed-in people get one.
  const signedIn = await apiUser(request, "agent");
  if (!signedIn.ok) return signedIn.response;
  const { caller } = signedIn;
  const { asker } = caller;

  if (!canRun("chat")) {
    return Response.json(
      { error: "The model isn't available" } satisfies UnavailableChatResponse,
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const json = await readJson(request, MAX_BODY_BYTES);
  if (!json.ok) return json.response;

  const parsed = PostChatRequest.safeParse(json.body);
  if (!parsed.success) return invalid(parsed.error.issues);

  const every = [
    ...readingTools({
      reader: asker ? { person: asker, keepAlive: after } : undefined,
    }),
    // Only a person can send a draft, so a service gets none.
    ...(parsed.data.drafts && asker ? draftTools(asker) : []),
  ];
  // Every tool, not only the caller's: an earlier reply may have used
  // one from before their level was lowered.
  const checked = await checkMessages(
    parsed.data.messages,
    chatTools(every, "admin"),
  );
  if (!checked.ok) return invalid(checked.issues);

  // Only what the caller's own level may use: the service's, when it's a
  // service. read_url reads only links from this conversation, in full.
  const tools = chatTools(every, caller.level, checked.messages);

  // Whose the summary's, the reply's and the memory's calls are.
  const charged = { person: caller.person, keepAlive: after };

  // Forget everything from here on also covers what this exchange teaches.
  const startedAt = new Date();

  // Facts learned now reach the next reply, not this one. Read alongside the
  // limit, so the two waits don't add up; recall never throws.
  const recalled = asker ? recall(asker) : [];

  // Counted only once the conversation is valid, just before the model runs.
  let limit, system;
  try {
    [limit, system] = await Promise.all([
      takeRateLimit(chatReplyLimit, caller.id),
      promptOf(systemName, caller.id, systemPrompt),
    ]);
  } catch (error) {
    // A reply costs money, so without a count there's no reply. Nor without
    // the saved prompt: the code's could undo a rollback.
    if (!databaseUnavailable(error)) throw error;
    console.error("The chat API couldn't reach the database:", reasonOf(error));
    return Response.json(
      { error: "The database didn't answer" } satisfies UnavailableChatResponse,
      { status: 503, headers: noStore },
    );
  }
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" } satisfies TooManyChatResponse,
      {
        status: 429,
        headers: { ...noStore, "Retry-After": String(limit.retryAfter) },
      },
    );
  }

  // Past the budget, the middle of the conversation is summed up by the small
  // model; within it, nothing is called. It runs alongside the memory read,
  // stops when the person does, and neither throws.
  const [known, fitted] = await Promise.all([
    recalled,
    withTrace(charged, () =>
      compact(
        checked.messages,
        config.chatContextBudget,
        () => modelFor("summarize"),
        { abortSignal: request.signal },
      ),
    ),
  ]);

  // The reply hands over its exchange just before its stream ends, and only
  // when it finished normally; after() runs once the response has gone out.
  let finished: Exchange | undefined;
  after(async () => {
    const exchange = finished;
    if (exchange && asker) {
      await withTrace(charged, () =>
        learnFrom(asker, exchange, known, modelFor("extract"), startedAt),
      );
    }
  });

  return withTrace(charged, () =>
    streamReply({
      messages: fitted.messages,
      tools,
      system,
      note: [memoryNote(known), fitted.summary && contextNote(fitted.summary)]
        .filter(Boolean)
        .join("\n\n"),
      onReply: (exchange) => {
        finished = exchange;
      },
      abortSignal: request.signal,
    }),
  );
}
