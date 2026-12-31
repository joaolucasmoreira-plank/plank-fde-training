// Runs the evals on each model in the routing table, called directly, with
// no fallback, and prints one Markdown table of how well each one does, what
// a case costs and its p95 latency:
//
//   pnpm routes [--task chat|extract|triage] [--provider anthropic|google] [--runs 1-10]
//
// The costs and times are read back from the traces in DATABASE_URL's
// Postgres. Like pnpm eval, it loads .env.local with Node's
// --env-file-if-exists and runs with the react-server condition. The extract
// task renders its documents in the installed Google Chrome.

import { config } from "../src/lib/config.ts";
import {
  chatSuite,
  extractSuite,
  triageSuite,
  type Case,
} from "../src/lib/eval-suite.ts";
import { canRun, hasKey, modelFor, modelOf } from "../src/lib/routing.ts";
import type { AnswerTask } from "../src/lib/scoreboard.ts";
import type { Route } from "../src/lib/settings.ts";
import { systemPrompt, systemVersion } from "../src/lib/system-prompt.ts";
import { printable } from "./commands.ts";
import {
  formatRow,
  measure,
  metered,
  parseRoutesArgs,
  providerOf,
  tableHeader,
  type Row,
} from "./route-table.ts";

const load: Record<AnswerTask, () => Promise<Case[]>> = {
  chat: () =>
    chatSuite({ id: systemVersion, text: systemPrompt }, modelFor("judge")),
  extract: extractSuite,
  triage: triageSuite,
};

/**
 * How fast each route may be called. Google's free tier allowed 15 calls a
 * minute on the small model and 5 on the large one on 2026-12-23, so theirs
 * go one at a time, just under that.
 */
const pace: Record<Route, { atOnce: number; gapMs: number }> = {
  "anthropic/small": { atOnce: 8, gapMs: 0 },
  "anthropic/large": { atOnce: 8, gapMs: 0 },
  "google/small": { atOnce: 1, gapMs: 4_300 },
  "google/large": { atOnce: 1, gapMs: 12_500 },
};

let code = 0;
try {
  const { tasks, routes, runs } = parseRoutesArgs(process.argv.slice(2));
  const missing = [
    !hasKey("anthropic") && "ANTHROPIC_API_KEY",
    !config.databaseUrl && "DATABASE_URL",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`Set ${missing.join(" and ")} in .env.local.`);
  }
  if (tasks.includes("chat") && !canRun("judge")) {
    throw new Error("ROUTES sends judge to a provider with no key.");
  }
  // A key that is another provider's throws here, before any call.
  const meters = new Map(
    routes
      .filter((route) => hasKey(providerOf(route)))
      .map((route) => [route, metered(modelOf(route), pace[route].gapMs)]),
  );
  const cases = new Map(
    await Promise.all(
      tasks.map(async (task) => [task, await load[task]()] as const),
    ),
  );

  // Each route's tasks run one after another, and the routes side by side:
  // each is another model, with limits of its own.
  const rows = new Map<Route, Promise<Row>[]>();
  for (const route of routes) {
    let before: Promise<unknown> = Promise.resolve();
    rows.set(
      route,
      tasks.map((task) => {
        const row = before.then(() => rowOf(task, route));
        before = row.catch(() => {});
        return row;
      }),
    );
  }
  async function rowOf(task: AnswerTask, route: Route): Promise<Row> {
    const meter = meters.get(route);
    if (!meter) return { task, route, reason: "no key" };
    return measure({
      task,
      route,
      meter,
      cases: Array.from({ length: runs }, () => cases.get(task) ?? []).flat(),
      atOnce: pace[route].atOnce,
    });
  }

  tableHeader.forEach((line) => console.log(line));
  // Every row that worked is printed, since it was paid for, before a
  // failed one fails the run.
  const failures: unknown[] = [];
  for (const [index] of tasks.entries()) {
    for (const route of routes) {
      const [result] = await Promise.allSettled([rows.get(route)?.[index]]);
      if (result.status === "rejected") {
        failures.push(result.reason);
      } else if (result.value) {
        console.log(formatRow(result.value));
      }
    }
  }
  if (failures.length > 0) throw failures[0];
} catch (error) {
  console.error(
    printable(error instanceof Error ? error.message : String(error), {
      keepLines: true,
    }),
  );
  code = 1;
}
// The database connection stays open, which would keep Node running. A pipe
// on macOS takes writes asynchronously, so exit once they're out.
process.stdout.write("", () => process.exit(code));
