import { z } from "zod";

export const teams = [
  "operations",
  "engineering",
  "finance",
  "people",
  "it",
] as const;

export const priorities = ["low", "normal", "high", "urgent"] as const;

export const statuses = ["open", "in_progress", "done"] as const;

/** What someone submits when they file a request. */
export const requestInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Enter a title.")
    .max(120, "Keep the title under 120 characters."),
  details: z
    .string()
    .trim()
    .min(1, "Describe what you need.")
    .max(2000, "Keep the details under 2,000 characters."),
  team: z.enum(teams).default("operations"),
  priority: z.enum(priorities).default("normal"),
});

/** A request as WorkBot stores it. */
export const requestSchema = requestInputSchema.extend({
  id: z.uuid(),
  status: z.enum(statuses),
  createdAt: z.iso.datetime(),
});

export type Team = (typeof teams)[number];
export type Priority = (typeof priorities)[number];
export type Status = (typeof statuses)[number];
export type RequestInput = z.input<typeof requestInputSchema>;
export type Request = z.infer<typeof requestSchema>;
