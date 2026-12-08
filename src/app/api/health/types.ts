import { z } from "zod";

/** GET takes no query parameters; unknown ones are ignored. */
export const GetHealthRequest = z.object({});
export type GetHealthRequest = z.infer<typeof GetHealthRequest>;

/** The server is up and the database answered. */
export const GetHealthResponse = z.object({
  status: z.literal("ok"),
  commit: z.string(),
  database: z.literal("ok"),
});
export type GetHealthResponse = z.infer<typeof GetHealthResponse>;

/** The server is up, but the database didn't answer (503). */
export const UnavailableHealthResponse = z.object({
  status: z.literal("error"),
  commit: z.string(),
  database: z.literal("unreachable"),
});
export type UnavailableHealthResponse = z.infer<
  typeof UnavailableHealthResponse
>;
