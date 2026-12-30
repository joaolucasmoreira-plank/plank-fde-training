import { z } from "zod";

import { priorities, statuses } from "./options.ts";

export { priorities, statuses };

// Postgres can't store a null character in a text column, so text holding one
// is refused here, as invalid input, instead of failing when it's saved.
const noNullCharacter = [
  (value: string) => !value.includes("\0"),
  "Remove the null character.",
] as const;

/**
 * A request as the browser composes it, before the server checks its team:
 * the browser doesn't have the customer's teams.
 */
export const RequestDraft = z.object({
  title: z
    .string({ error: "Enter a title." })
    .trim()
    .min(1, "Enter a title.")
    .max(120, "Keep the title to 120 characters or fewer.")
    .refine(...noNullCharacter),
  details: z
    .string({ error: "Describe what you need." })
    .trim()
    .min(1, "Describe what you need.")
    .max(2000, "Keep the details to 2,000 characters or fewer.")
    .refine(...noNullCharacter),
  team: z.string({ error: "Choose a team." }).optional(),
  priority: z
    .enum(priorities, { error: "Choose a priority." })
    .default("normal"),
});

/** The schemas for a customer's teams. src/lib/requests/schemas.ts has this customer's. */
export function requestModel({
  teams,
  defaultTeam,
}: {
  teams: readonly string[];
  defaultTeam: string;
}) {
  /** What someone submits when they file a request. */
  const requestInputSchema = RequestDraft.extend({
    team: z.enum(teams, { error: "Choose a team." }).default(defaultTeam),
  });
  /** A request as WorkBot stores it. */
  const workRequestSchema = requestInputSchema.extend({
    id: z.uuid(),
    status: z.enum(statuses),
    createdAt: z.iso.datetime(),
  });
  return { requestInputSchema, workRequestSchema };
}

type Schemas = ReturnType<typeof requestModel>;

export type Team = string;
export type Priority = (typeof priorities)[number];
export type Status = (typeof statuses)[number];
export type RequestInput = z.input<Schemas["requestInputSchema"]>;
export type WorkRequest = z.infer<Schemas["workRequestSchema"]>;
