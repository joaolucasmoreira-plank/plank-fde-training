// How `pnpm routes` reads its flags, runs an eval on one route and prints
// the table. Plain functions, so tests run them with scripted models.

import { parseArgs } from "node:util";

import { APICallError, RetryError, wrapLanguageModel } from "ai";

import type { Case } from "../src/lib/eval-suite.ts";
import { stats } from "../src/lib/eval.ts";
import { providerNames, type ProviderName } from "../src/lib/routing.ts";
import { answerTasks, type AnswerTask } from "../src/lib/scoreboard.ts";
import { allRoutes, type Route } from "../src/lib/settings.ts";
import { spend, withTrace } from "../src/lib/tracing.ts";

/** Who the run's model calls are charged to. */
export const person = "routes";

/** The names each task's calls are traced under. */
export const traceNames: Record<AnswerTask, string[]> = {
  chat: ["eval"],
  extract: ["classify", "extract"],
  triage: ["intake"],
};

const maxRuns = 10;

const usage = `Usage: pnpm routes [--task ${answerTasks.join("|")}] [--provider ${providerNames.join("|")}] [--runs 1-${maxRuns}]`;

export type RoutesArgs = {
  tasks: AnswerTask[];
  routes: Route[];
  runs: number;
};

/** The one value a flag names, or all of them without the flag. */
function pick<T extends string>(
  flag: string,
  value: string | undefined,
  all: readonly T[],
): T[] {
  if (value === undefined) return [...all];
  const known = all.find((one) => one === value);
  if (known === undefined) {
    throw new Error(
      `--${flag} must be one of ${all.join(", ")}, not "${value}".`,
    );
  }
  return [known];
}

/** Reads the flags, or throws a message that ends with the usage line. */
export function parseRoutesArgs(argv: string[]): RoutesArgs {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        task: { type: "string" },
        provider: { type: "string" },
        runs: { type: "string", default: "2" },
      },
    });
    const runs = Number(values.runs);
    if (!/^\d+$/.test(values.runs) || runs < 1 || runs > maxRuns) {
      throw new Error(
        `--runs must be a whole number from 1 to ${maxRuns}, not "${values.runs}".`,
      );
    }
    const providers = pick("provider", values.provider, providerNames);
    return {
      tasks: pick("task", values.task, answerTasks),
      routes: allRoutes.filter((route) =>
        providers.includes(providerOf(route)),
      ),
      runs,
    };
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${usage}`);
  }
}

export const providerOf = (route: Route) => route.split("/")[0] as ProviderName;

/** Why a route has no numbers. Anything else that goes wrong fails the run. */
export type Reason =
  "no key" | "free limit reached" | "overloaded" | "too slow";

class UnmeasuredError extends Error {
  readonly reason: Reason;
  constructor(reason: Reason, cause: unknown) {
    super(reason, { cause });
    this.reason = reason;
  }
}

/** Why the measured model couldn't be measured, or undefined for a failure to show. */
function reasonFor(error: unknown, provider: ProviderName): Reason | undefined {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  // The evals pass no signal but their own time limits. The AI SDK throws an
  // AbortError when one ends while it waits to retry.
  if (last instanceof Error && /^(Timeout|Abort)Error$/.test(last.name)) {
    return "too slow";
  }
  // Only Google's free tier is expected to turn calls away.
  if (provider !== "google" || !APICallError.isInstance(last)) return undefined;
  if (last.statusCode === 429) return "free limit reached";
  if (last.statusCode === 503) return "overloaded";
  return undefined;
}

type Model = ReturnType<typeof wrapLanguageModel>;

/**
 * The model with its calls counted, and started at least `gapMs` apart. A
 * wait isn't in a call's trace, which starts after it, but does count in the
 * eval's own time limit, so a case awaits `ready` before it starts. One
 * serves all of a route's tasks, so the gap holds between them too.
 */
export function metered(model: Model, gapMs = 0) {
  let calls = 0;
  let next = 0;
  const ready = () =>
    new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, next - Date.now())),
    );
  const wrapped = wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: async ({ doGenerate, params }) => {
        const wait = Math.max(0, next - Date.now());
        next = Date.now() + wait + gapMs;
        await new Promise((resolve) => setTimeout(resolve, wait));
        params.abortSignal?.throwIfAborted();
        calls++;
        return doGenerate();
      },
    },
  });
  return { model: wrapped, ready, calls: () => calls };
}

export type Row = { task: AnswerTask; route: Route } & (
  | { reason: Reason }
  | {
      mean: number;
      sd: number;
      dollarsPerCase: number;
      p95: number | null;
      calls: number;
    }
);

export type MeasureOptions = {
  task: AnswerTask;
  route: Route;
  meter: ReturnType<typeof metered>;
  /** Every case to score, each run's copy included. */
  cases: Case[];
  /** How many cases to score at once. */
  atOnce: number;
};

/**
 * Scores every case on one route, then reads its cost and p95 back from the
 * traces. A failure stops the cases that haven't started, and waits for the
 * others, so their traces are saved.
 */
export async function measure({
  task,
  route,
  meter,
  cases,
  atOnce,
}: MeasureOptions): Promise<Row> {
  const since = new Date();
  const before = meter.calls();
  const provider = providerOf(route);
  const ask = async <T>(call: () => Promise<T>) => {
    try {
      return await call();
    } catch (error) {
      const reason = reasonFor(error, provider);
      throw reason ? new UnmeasuredError(reason, error) : error;
    }
  };

  const left = [...cases];
  const scores: number[] = [];
  const work = async () => {
    try {
      for (let next = left.shift(); next; next = left.shift()) {
        await meter.ready();
        scores.push((await next.score(() => meter.model, ask)).score);
      }
    } catch (error) {
      left.length = 0;
      throw error;
    }
  };
  const ended = await withTrace({ person }, () =>
    Promise.allSettled(Array.from({ length: atOnce }, work)),
  );
  const errors = ended.flatMap((one) =>
    one.status === "rejected" ? [one.reason as unknown] : [],
  );
  const failure = errors.find((error) => !(error instanceof UnmeasuredError));
  if (failure !== undefined) throw failure;
  const [unmeasured] = errors;
  if (unmeasured instanceof UnmeasuredError) {
    return { task, route, reason: unmeasured.reason };
  }

  const { calls, dollars, p95, unpriced } = await spend(
    { person, names: traceNames[task], model: meter.model.modelId },
    since,
  );
  const made = meter.calls() - before;
  if (calls !== made) {
    throw new Error(
      `${task} on ${route} made ${made} calls, but the database has ${calls} traces, so its cost would be wrong.`,
    );
  }
  if (unpriced > 0) {
    throw new Error(
      `${task} on ${route} has calls that worked with no price (${unpriced}), so its cost would be wrong.`,
    );
  }
  return {
    task,
    route,
    ...stats(scores),
    dollarsPerCase: dollars / cases.length,
    p95,
    calls,
  };
}

export const tableHeader = [
  "| Task | Route | Score | SD | $/case | p95 ms | Calls |",
  "| --- | --- | --- | --- | --- | --- | --- |",
];

export function formatRow(row: Row): string {
  const cells =
    "reason" in row
      ? [row.reason, "", "", "", ""]
      : [
          row.mean.toFixed(2),
          row.sd.toFixed(2),
          `$${row.dollarsPerCase.toFixed(4)}`,
          row.p95 === null ? "" : Math.round(row.p95),
          row.calls,
        ];
  return `| ${[row.task, row.route, ...cells].join(" | ")} |`;
}
