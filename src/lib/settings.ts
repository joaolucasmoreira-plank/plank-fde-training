// What the product decides and a customer may change: the models each task
// tries, and how long a web page is used. This file holds the order of
// precedence, and src/lib/customer.ts exports the result as `settings`.

import { z } from "zod";

import file from "../../content/defaults.json" with { type: "json" };

import { checkFile } from "./check-file.ts";

/** The kinds of work a model does. docs/routing.md says what each one is. */
export const tasks = [
  "chat",
  "generate",
  "research",
  "summarize",
  "extract",
  "triage",
  "read",
  "judge",
] as const;
export type Task = (typeof tasks)[number];

/** Each provider and size. src/lib/routing.ts has the model behind each. */
export const allRoutes = [
  "anthropic/small",
  "anthropic/large",
  "google/small",
  "google/large",
] as const;
export type Route = (typeof allRoutes)[number];

/** A task's routes, in the order a call tries them. */
const Routes = z
  .tuple([z.enum(allRoutes)], z.enum(allRoutes))
  .refine((routes) => new Set(routes).size === routes.length, {
    error: "A route is named twice",
  });

const hours = z.number().positive();
const WebPages = z.strictObject({
  /** Under this age, a kept page is used as it is. Older, it's also replaced. */
  freshHours: hours,
  /** Over this age, a kept page is no longer used. */
  keptHours: hours,
});

const inOrder = [
  ({ freshHours, keptHours }: z.infer<typeof WebPages>) =>
    freshHours <= keptHours,
  { error: "A page can't be fresh for longer than it's kept" },
] as const;

/** Everything in content/defaults.json. */
export const Settings = z.strictObject({
  routes: z.record(z.enum(tasks), Routes),
  webPages: WebPages.refine(...inOrder),
});
export type Settings = z.infer<typeof Settings>;

export const defaults = checkFile(Settings, file, "content/defaults.json");

/** A customer's `settings`: only what differs from the defaults. */
export const Overrides = z.strictObject({
  routes: z.partialRecord(z.enum(tasks), Routes).optional(),
  webPages: WebPages.partial()
    .refine(
      (pages) => inOrder[0]({ ...defaults.webPages, ...pages }),
      inOrder[1],
    )
    .optional(),
});
export type Overrides = z.infer<typeof Overrides>;

/**
 * The settings a deployment runs on. A customer's value replaces the
 * default's, one task or one age at a time. Then `env.routes`, ROUTES's
 * comma-separated `task=provider/size` pairs, each goes ahead of its task's
 * other routes. A pair that names no task or no route, or a task named twice,
 * throws.
 */
export function resolve(
  defaults: Settings,
  overrides: Overrides,
  env: { routes: string },
): Settings {
  const routes = { ...defaults.routes, ...overrides.routes };
  const webPages = { ...defaults.webPages, ...overrides.webPages };
  const named = new Set<Task>();
  for (const pair of env.routes.trim() === "" ? [] : env.routes.split(",")) {
    const [name, value, ...rest] = pair.trim().split("=");
    const task = tasks.find((known) => known === name);
    const route = allRoutes.find((known) => known === value);
    if (!task || !route || rest.length > 0) {
      throw new Error(
        `Invalid ROUTES pair "${pair.trim()}". Expected task=provider/size, with a task from: ${tasks.join(", ")}; and a route from: ${allRoutes.join(", ")}.`,
      );
    }
    if (named.has(task)) throw new Error(`ROUTES names ${task} twice.`);
    named.add(task);
    routes[task] = [route, ...routes[task].filter((other) => other !== route)];
  }
  return { routes, webPages };
}
