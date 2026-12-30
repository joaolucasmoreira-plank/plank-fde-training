import { z } from "zod";

import { workRequestSchema } from "@/lib/requests/schemas";
import { maxTurnLength } from "@/lib/voice-model";

/** The most turns a call sends. */
export const maxTurns = 10;
export { maxTurnLength };

const Turn = z.object({
  speaker: z.enum(["caller", "workbot"]),
  text: z
    .string({ error: "Write what was said." })
    .trim()
    .min(1, "Write what was said.")
    .max(maxTurnLength, `Keep each turn to ${maxTurnLength} characters.`),
});

/** The call so far, ending with what the caller just said. */
export const PostVoiceRequest = z.object({
  turns: z
    .array(Turn)
    .min(1, "Send the call's turns.")
    .max(maxTurns, `Send at most ${maxTurns} turns.`)
    .refine((turns) => turns.at(-1)?.speaker === "caller", {
      error: "The last turn must be the caller's.",
    }),
});
export type PostVoiceRequest = z.infer<typeof PostVoiceRequest>;

/**
 * WorkBot's next line, and the request it filed when the line ends the call
 * (201), or null when it asks a question (200).
 */
export const PostVoiceResponse = z.object({
  say: z.string(),
  request: workRequestSchema.nullable(),
});
export type PostVoiceResponse = z.infer<typeof PostVoiceResponse>;

/** Every 400 has this shape: a problem per field, without the input. */
export const InvalidVoiceResponse = z.object({
  error: z.literal("Invalid request"),
  issues: z.array(
    z.object({
      path: z.array(z.union([z.string(), z.number()])),
      message: z.string(),
    }),
  ),
});
export type InvalidVoiceResponse = z.infer<typeof InvalidVoiceResponse>;

/** A body refused before it is read: wrong content type (415) or too large (413). */
export const RejectedVoiceResponse = z.object({ error: z.string() });
export type RejectedVoiceResponse = z.infer<typeof RejectedVoiceResponse>;

/** No one is signed in, or the person isn't allowed (401). */
export const UnauthorizedVoiceResponse = z.object({
  error: z.literal("Sign in first"),
});
export type UnauthorizedVoiceResponse = z.infer<
  typeof UnauthorizedVoiceResponse
>;

/** Too many turns, or too many new requests, lately (429). */
export const TooManyVoiceResponse = z.object({
  error: z.literal("Too many requests"),
});
export type TooManyVoiceResponse = z.infer<typeof TooManyVoiceResponse>;

/** The model answered, but not with a valid line or request, so nothing was filed (502). */
export const BadAnswerVoiceResponse = z.object({
  error: z.literal("The model's answer wasn't valid"),
});
export type BadAnswerVoiceResponse = z.infer<typeof BadAnswerVoiceResponse>;

/** The model or the database didn't answer, or there's no model key (503). */
export const UnavailableVoiceResponse = z.object({
  error: z.enum([
    "The model isn't available",
    "The model didn't answer",
    "The database didn't answer",
  ]),
});
export type UnavailableVoiceResponse = z.infer<typeof UnavailableVoiceResponse>;
