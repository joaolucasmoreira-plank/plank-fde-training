import {
  chatAvailable,
  chatTools,
  checkMessages,
  streamReply,
} from "@/lib/chat";
import { currentUser } from "@/lib/auth";
import { invalid, readJson } from "@/lib/json-body";

import {
  PostChatRequest,
  type UnauthorizedChatResponse,
  type UnavailableChatResponse,
} from "./types";

/**
 * A conversation sends its whole history every time, tool results included,
 * so this leaves room for long chats; anything past it is refused unread.
 */
const MAX_BODY_BYTES = 256 * 1024;

export async function POST(request: Request) {
  // Each reply costs money, so only signed-in people get one.
  if (!(await currentUser())) {
    return Response.json(
      { error: "Sign in first" } satisfies UnauthorizedChatResponse,
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!chatAvailable()) {
    return Response.json(
      { error: "The model isn't available" } satisfies UnavailableChatResponse,
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const json = await readJson(request, MAX_BODY_BYTES);
  if (!json.ok) return json.response;

  const parsed = PostChatRequest.safeParse(json.body);
  if (!parsed.success) return invalid(parsed.error.issues);

  const tools = chatTools();
  const checked = await checkMessages(parsed.data.messages, tools);
  if (!checked.ok) return invalid(checked.issues);

  return streamReply({
    messages: checked.messages,
    tools,
    abortSignal: request.signal,
  });
}
