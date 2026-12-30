import { z } from "zod";

import { maxMessageLength, minMessageLength } from "@/lib/intake";
import { workRequestSchema } from "@/lib/requests/schemas";

const lengthMessage = `Write the message in ${minMessageLength} to ${maxMessageLength.toLocaleString("en-US")} characters.`;

/** A message written the way people write emails, greeting and sign-off included. */
export const PostIntakeRequest = z.object({
  message: z
    .string({ error: "Write the message." })
    .trim()
    .min(minMessageLength, lengthMessage)
    .max(maxMessageLength, lengthMessage),
});
export type PostIntakeRequest = z.infer<typeof PostIntakeRequest>;

/** The request the message became: the same shape `POST /api/requests` answers. */
export const PostIntakeResponse = z.object({ request: workRequestSchema });
export type PostIntakeResponse = z.infer<typeof PostIntakeResponse>;

/** Every 400 has this shape: a problem per field, without the input. */
export const InvalidIntakeResponse = z.object({
  error: z.literal("Invalid request"),
  issues: z.array(
    z.object({
      path: z.array(z.union([z.string(), z.number()])),
      message: z.string(),
    }),
  ),
});
export type InvalidIntakeResponse = z.infer<typeof InvalidIntakeResponse>;

/** A body refused before it is read: wrong content type (415) or too large (413). */
export const RejectedIntakeResponse = z.object({ error: z.string() });
export type RejectedIntakeResponse = z.infer<typeof RejectedIntakeResponse>;

/** No one is signed in, or the person isn't allowed (401). */
export const UnauthorizedIntakeResponse = z.object({
  error: z.literal("Sign in first"),
});
export type UnauthorizedIntakeResponse = z.infer<
  typeof UnauthorizedIntakeResponse
>;

/** The person created too many requests lately (429), counted with the form's. */
export const TooManyIntakeResponse = z.object({
  error: z.literal("Too many requests"),
});
export type TooManyIntakeResponse = z.infer<typeof TooManyIntakeResponse>;

/** The model answered, but not with a valid request, so nothing was filed (502). */
export const BadTriageIntakeResponse = z.object({
  error: z.literal("The model's triage wasn't a valid request"),
});
export type BadTriageIntakeResponse = z.infer<typeof BadTriageIntakeResponse>;

/** The model or the database didn't answer, or there's no model key (503). */
export const UnavailableIntakeResponse = z.object({
  error: z.enum([
    "The model isn't available",
    "The model didn't answer",
    "The database didn't answer",
  ]),
});
export type UnavailableIntakeResponse = z.infer<
  typeof UnavailableIntakeResponse
>;
