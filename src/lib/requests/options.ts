// The choices a request can take. Kept free of Zod so Client Components can
// import them without shipping the schema to the browser.

import file from "../../../content/customer.json" with { type: "json" };

/** The customer's team ids. src/lib/customer.ts checks the file they come from. */
export const teams = file.teams.map(({ id }) => id) as [string, ...string[]];

/** Each team's name, by its id. */
export const teamLabels: Record<string, string> = Object.fromEntries(
  file.teams.map(({ id, label }) => [id, label]),
);

/** The team a request goes to when nobody chose one. */
export const defaultTeam = file.defaultTeam;

export const priorities = ["low", "normal", "high", "urgent"] as const;

export const statuses = ["open", "in_progress", "done"] as const;
