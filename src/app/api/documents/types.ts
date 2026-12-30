import { z } from "zod";

import { StoredDocument } from "@/lib/documents";
import { maxTextChars, mediaTypes } from "@/lib/extract";
import { maxUploadBytes } from "@/lib/upload";
import { workRequestSchema } from "@/lib/requests/schemas";
import { checkUrl } from "@/lib/web";

const textLength = `Send the text in 1 to ${maxTextChars.toLocaleString("en-US")} characters.`;

/**
 * A document as JSON: its text, or the address of a public http or https
 * page, read once as text. A PDF or an image goes as multipart form data
 * instead, under `document`.
 */
export const PostDocumentsRequest = z.union([
  z.strictObject({
    text: z
      .string({ error: "Send the text." })
      .trim()
      .min(1, textLength)
      .max(maxTextChars, textLength),
  }),
  z.strictObject({
    url: z.url({ error: "Send a URL." }).check((ctx) => {
      try {
        checkUrl(new URL(ctx.value));
      } catch (error) {
        ctx.issues.push({
          code: "custom",
          input: ctx.value,
          message: (error as Error).message,
        });
      }
    }),
  }),
]);
export type PostDocumentsRequest = z.infer<typeof PostDocumentsRequest>;

/** A PDF or an image of at most 4 MB, as multipart form data under `document`. */
export const PostDocumentsForm = z.object({
  document: z
    .instanceof(File, { error: "Send the file under document." })
    .refine((file) => file.size > 0, "The file is empty.")
    .refine(
      (file) => (mediaTypes as readonly string[]).includes(file.type),
      `Send one of ${mediaTypes.join(", ")}.`,
    )
    .refine(
      (file) => file.size <= maxUploadBytes,
      "Send a file of 4 MB or less.",
    ),
});
export type PostDocumentsForm = z.infer<typeof PostDocumentsForm>;

/** The request the document filed, and the document as WorkBot read it. */
export const PostDocumentsResponse = z.object({
  request: workRequestSchema,
  document: StoredDocument,
});
export type PostDocumentsResponse = z.infer<typeof PostDocumentsResponse>;

/** Every 400 has this shape: a problem per field, without the input. */
export const InvalidDocumentsResponse = z.object({
  error: z.literal("Invalid request"),
  issues: z.array(
    z.object({
      path: z.array(z.union([z.string(), z.number()])),
      message: z.string(),
    }),
  ),
});
export type InvalidDocumentsResponse = z.infer<typeof InvalidDocumentsResponse>;

/** A body refused before it is read: from another site (403), wrong content type (415) or too large (413). */
export const RejectedDocumentsResponse = z.object({ error: z.string() });
export type RejectedDocumentsResponse = z.infer<
  typeof RejectedDocumentsResponse
>;

/** No one is signed in, or the person isn't allowed (401). */
export const UnauthorizedDocumentsResponse = z.object({
  error: z.literal("Sign in first"),
});
export type UnauthorizedDocumentsResponse = z.infer<
  typeof UnauthorizedDocumentsResponse
>;

/** The person created too many requests lately (429), counted with the form's. */
export const TooManyDocumentsResponse = z.object({
  error: z.literal("Too many requests"),
});
export type TooManyDocumentsResponse = z.infer<typeof TooManyDocumentsResponse>;

/** The model answered, but not with a record of the document, so nothing was filed (502). */
export const BadReadingDocumentsResponse = z.object({
  error: z.literal("The model's reading wasn't a valid document"),
});
export type BadReadingDocumentsResponse = z.infer<
  typeof BadReadingDocumentsResponse
>;

/** The model or the database didn't answer, or there's no model key (503). */
export const UnavailableDocumentsResponse = z.object({
  error: z.enum([
    "The model isn't available",
    "The model didn't answer",
    "The database didn't answer",
  ]),
});
export type UnavailableDocumentsResponse = z.infer<
  typeof UnavailableDocumentsResponse
>;
