import { z } from "zod";

import { requestInputSchema, workRequestSchema } from "@/lib/requests/schemas";

/** GET takes no query parameters; unknown ones are ignored. */
export const GetRequestsRequest = z.object({});
export type GetRequestsRequest = z.infer<typeof GetRequestsRequest>;

export const GetRequestsResponse = z.object({
  requests: z.array(workRequestSchema),
});
export type GetRequestsResponse = z.infer<typeof GetRequestsResponse>;

/** The same schema the intake form uses, so both accept the same input. */
export const PostRequestsRequest = requestInputSchema;
export type PostRequestsRequest = z.input<typeof PostRequestsRequest>;

export const PostRequestsResponse = z.object({ request: workRequestSchema });
export type PostRequestsResponse = z.infer<typeof PostRequestsResponse>;

/** Every 400 has this shape: a problem per field, without the input. */
export const InvalidRequestResponse = z.object({
  error: z.literal("Invalid request"),
  issues: z.array(
    z.object({
      path: z.array(z.union([z.string(), z.number()])),
      message: z.string(),
    }),
  ),
});
export type InvalidRequestResponse = z.infer<typeof InvalidRequestResponse>;

/** A body refused before it is read: wrong content type (415) or too large (413). */
export const RejectedRequestResponse = z.object({ error: z.string() });
export type RejectedRequestResponse = z.infer<typeof RejectedRequestResponse>;

/** The database didn't answer (503). Says only that, never why. */
export const UnavailableRequestsResponse = z.object({
  error: z.literal("The database didn't answer"),
});
export type UnavailableRequestsResponse = z.infer<
  typeof UnavailableRequestsResponse
>;

/** No one is signed in, or the person isn't allowed (401). */
export const UnauthorizedRequestsResponse = z.object({
  error: z.literal("Sign in first"),
});
export type UnauthorizedRequestsResponse = z.infer<
  typeof UnauthorizedRequestsResponse
>;

/** The person created too many requests lately (429). `Retry-After` says when to try again. */
export const TooManyRequestsResponse = z.object({
  error: z.literal("Too many requests"),
});
export type TooManyRequestsResponse = z.infer<typeof TooManyRequestsResponse>;
