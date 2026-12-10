import { z } from "zod";

/**
 * What useChat sends: the chat's id and the whole conversation. Each message
 * is checked against the AI SDK's own shapes and the tools' schemas after
 * this, so here it only has to be there. Other fields useChat adds, such as
 * `trigger`, are ignored.
 */
export const PostChatRequest = z.object({
  id: z.string().min(1),
  messages: z.array(z.unknown()).min(1),
});
export type PostChatRequest = z.infer<typeof PostChatRequest>;

/**
 * One line of the UI message stream, sent as server-sent events
 * (`data: {...}`, then `data: [DONE]`). The AI SDK defines every part; only
 * its type is fixed here.
 */
export const PostChatResponse = z.looseObject({ type: z.string() });
export type PostChatResponse = z.infer<typeof PostChatResponse>;

/** Every 400 has this shape: a problem per field, without the input. */
export const InvalidChatResponse = z.object({
  error: z.literal("Invalid request"),
  issues: z.array(
    z.object({
      path: z.array(z.union([z.string(), z.number()])),
      message: z.string(),
    }),
  ),
});
export type InvalidChatResponse = z.infer<typeof InvalidChatResponse>;

/** A body refused before it is read: wrong content type (415) or too large (413). */
export const RejectedChatResponse = z.object({ error: z.string() });
export type RejectedChatResponse = z.infer<typeof RejectedChatResponse>;

/** No Anthropic key is set (503). Says only that the model isn't available. */
export const UnavailableChatResponse = z.object({
  error: z.literal("The model isn't available"),
});
export type UnavailableChatResponse = z.infer<typeof UnavailableChatResponse>;

/** No one is signed in, or the person isn't allowed (401). */
export const UnauthorizedChatResponse = z.object({
  error: z.literal("Sign in first"),
});
export type UnauthorizedChatResponse = z.infer<typeof UnauthorizedChatResponse>;
