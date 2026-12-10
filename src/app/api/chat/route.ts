import {
  chatAvailable,
  chatTools,
  checkMessages,
  streamReply,
} from "@/lib/chat";
import { invalid, readJson } from "@/lib/json-body";

import { PostChatRequest, type UnavailableChatResponse } from "./types";

/**
 * A conversation sends its whole history every time, tool results included,
 * so this leaves room for long chats; anything past it is refused unread.
 */
const MAX_BODY_BYTES = 256 * 1024;

export async function POST(request: Request) {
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
