import { z } from "zod";

import { maxAudioBytes } from "@/lib/transcribe";

/** One clip the voice line recorded, of at most 1 MB, as multipart form data under `audio`. */
export const PostTranscribeForm = z.object({
  audio: z
    .instanceof(File, { error: "Send the recording under audio." })
    .refine((file) => file.size > 0, "The recording is empty.")
    .refine(
      (file) => file.type.startsWith("audio/"),
      "Send an audio recording.",
    )
    .refine(
      (file) => file.size <= maxAudioBytes,
      "Send a recording of 1 MB or less.",
    ),
});
export type PostTranscribeForm = z.infer<typeof PostTranscribeForm>;

/** What the caller said, trimmed: empty when nothing could be made out. */
export const PostTranscribeResponse = z.object({ text: z.string() });
export type PostTranscribeResponse = z.infer<typeof PostTranscribeResponse>;

/** Every 400 has this shape: a problem per field, without the input. */
export const InvalidTranscribeResponse = z.object({
  error: z.literal("Invalid request"),
  issues: z.array(
    z.object({
      path: z.array(z.union([z.string(), z.number()])),
      message: z.string(),
    }),
  ),
});
export type InvalidTranscribeResponse = z.infer<
  typeof InvalidTranscribeResponse
>;

/** A body refused before it is read: from another site (403), wrong content type (415) or too large (413). */
export const RejectedTranscribeResponse = z.object({ error: z.string() });
export type RejectedTranscribeResponse = z.infer<
  typeof RejectedTranscribeResponse
>;

/** No one is signed in, or the person isn't allowed (401). */
export const UnauthorizedTranscribeResponse = z.object({
  error: z.literal("Sign in first"),
});
export type UnauthorizedTranscribeResponse = z.infer<
  typeof UnauthorizedTranscribeResponse
>;

/** The person sent too many recordings lately (429). */
export const TooManyTranscribeResponse = z.object({
  error: z.literal("Too many requests"),
});
export type TooManyTranscribeResponse = z.infer<
  typeof TooManyTranscribeResponse
>;

/** Cohere answered, but not with a transcript (502). */
export const BadAnswerTranscribeResponse = z.object({
  error: z.literal("The transcriber's answer wasn't valid"),
});
export type BadAnswerTranscribeResponse = z.infer<
  typeof BadAnswerTranscribeResponse
>;

/** There's no Cohere key, or Cohere or the database didn't answer (503). */
export const UnavailableTranscribeResponse = z.object({
  error: z.enum([
    "The transcriber isn't available",
    "The transcriber didn't answer",
    "The database didn't answer",
  ]),
});
export type UnavailableTranscribeResponse = z.infer<
  typeof UnavailableTranscribeResponse
>;
