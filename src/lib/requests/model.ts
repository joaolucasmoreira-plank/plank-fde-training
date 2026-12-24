import { z } from "zod";

import { customer } from "../customer.ts";
import { priorities, statuses, teams } from "./options.ts";

export { priorities, statuses, teams };

// Postgres can't store a null character in a text column, so text holding one
// is refused here, as invalid input, instead of failing when it's saved.
const noNullCharacter = [
  (value: string) => !value.includes("\0"),
  "Remove the null character.",
] as const;

/** What someone submits when they file a request. */
export const requestInputSchema = z.object({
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
  team: z
    .enum(teams, { error: "Choose a team." })
    .default(customer.defaultTeam),
  priority: z
    .enum(priorities, { error: "Choose a priority." })
    .default("normal"),
});

/** A request as WorkBot stores it. */
export const workRequestSchema = requestInputSchema.extend({
  id: z.uuid(),
  status: z.enum(statuses),
  createdAt: z.iso.datetime(),
});

export type Team = (typeof teams)[number];
export type Priority = (typeof priorities)[number];
export type Status = (typeof statuses)[number];
export type RequestInput = z.input<typeof requestInputSchema>;
export type WorkRequest = z.infer<typeof workRequestSchema>;
