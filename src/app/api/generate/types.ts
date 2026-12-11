import { z } from "zod";

import { interfaceSpec, maxPromptLength } from "@/lib/interface-spec";

/**
 * The spec json-render's `useUIStream` sends with a new interface, when
 * nothing is on screen yet. It means the same as no `currentSpec`.
 */
function nothingOnScreen(value: unknown) {
  if (typeof value !== "object" || value === null) return false;
  const { root, elements, ...rest } = value as Record<string, unknown>;
  return (
    root === "" &&
    typeof elements === "object" &&
    elements !== null &&
    Object.keys(elements).length === 0 &&
    Object.keys(rest).length === 0
  );
}

/**
 * What to build, and for an edit the interface on screen (json-render's
 * `{ root, elements, state }`), which the model changes instead of starting
 * over. `useUIStream` sends the body as `{ prompt, context, currentSpec }`:
 * an empty `currentSpec` (`{ root: "", elements: {} }`) is a new interface,
 * and `context.previousSpec`, the same interface again, is checked and then
 * ignored. Nothing else is accepted: the instructions are built on the
 * server, so a field such as `system` or `model` is refused, not ignored.
 */
export const PostGenerateRequest = z.strictObject({
  prompt: z
    .string({ error: "Describe the interface." })
    .trim()
    .min(1, "Describe the interface.")
    .max(
      maxPromptLength,
      `Keep the prompt to ${maxPromptLength.toLocaleString("en-US")} characters or fewer.`,
    ),
  currentSpec: z.preprocess(
    (value) => (nothingOnScreen(value) ? undefined : value),
    interfaceSpec.optional(),
  ),
  context: z.strictObject({ previousSpec: interfaceSpec }).optional(),
});
export type PostGenerateRequest = z.infer<typeof PostGenerateRequest>;

/** A JSON Pointer: the whole document (`""`), or a path that starts with `/`. */
const pointer = z
  .string()
  .regex(/^(\/.*)?$/, "A JSON Pointer is empty or starts with /");

/**
 * One line of the plain-text stream: an RFC 6902 JSON patch that json-render
 * applies to the spec, with the fields its operation needs (`value` for add,
 * replace and test, `from` for move and copy). A new interface starts with
 * `{"op":"add","path":"/root",...}`. The model writes the lines, so a client
 * parses each one and skips any that don't fit this. A stream that is aborted
 * instead of ending normally was cut short: the model failed or ran out of
 * tokens.
 */
export const PostGenerateResponse = z.discriminatedUnion("op", [
  z.looseObject({
    op: z.enum(["add", "replace", "test"]),
    path: pointer,
    value: z.unknown().refine((value) => value !== undefined, "Needs a value"),
  }),
  z.looseObject({ op: z.literal("remove"), path: pointer }),
  z.looseObject({
    op: z.enum(["move", "copy"]),
    path: pointer,
    from: pointer,
  }),
]);
export type PostGenerateResponse = z.infer<typeof PostGenerateResponse>;

/** Every 400 has this shape: a problem per field, without the input. */
export const InvalidGenerateResponse = z.object({
  error: z.literal("Invalid request"),
  issues: z.array(
    z.object({
      path: z.array(z.union([z.string(), z.number()])),
      message: z.string(),
    }),
  ),
});
export type InvalidGenerateResponse = z.infer<typeof InvalidGenerateResponse>;

/** A body refused before it is read: wrong content type (415) or too large (413). */
export const RejectedGenerateResponse = z.object({ error: z.string() });
export type RejectedGenerateResponse = z.infer<typeof RejectedGenerateResponse>;

/**
 * No Anthropic key is set, or the database that counts interfaces and holds
 * the requests didn't answer (503). Says only which, never why.
 */
export const UnavailableGenerateResponse = z.object({
  error: z.enum(["The model isn't available", "The database didn't answer"]),
});
export type UnavailableGenerateResponse = z.infer<
  typeof UnavailableGenerateResponse
>;

/** No one is signed in, or the person isn't allowed (401). */
export const UnauthorizedGenerateResponse = z.object({
  error: z.literal("Sign in first"),
});
export type UnauthorizedGenerateResponse = z.infer<
  typeof UnauthorizedGenerateResponse
>;

/** The person asked for too many interfaces lately (429). `Retry-After` says when to try again. */
export const TooManyGenerateResponse = z.object({
  error: z.literal("Too many requests"),
});
export type TooManyGenerateResponse = z.infer<typeof TooManyGenerateResponse>;
