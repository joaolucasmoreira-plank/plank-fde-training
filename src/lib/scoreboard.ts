import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

// What /admin/evals reads from the repository: the eval runs that
// `pnpm eval --record` saved, the framework comparison and how the fleet's
// first tasks went. cli/ runs this file in Node, so it imports packages and
// relative paths only.

/** The evals that score a model's answers: each has cases to draft and models to compare. */
export const answerTasks = ["chat", "extract", "triage"] as const;
export type AnswerTask = (typeof answerTasks)[number];

/** Those, and the attacks WorkBot has to hold against. */
export const evalTasks = [...answerTasks, "security"] as const;
export type EvalTask = (typeof evalTasks)[number];

const text = z.string().trim().min(1);
const count = z.number().int().nonnegative();

const Run = z.strictObject({
  /** When it started, an ISO string in UTC. */
  at: z.iso.datetime(),
  /** The code it tested, ending in -dirty when that had uncommitted changes. */
  commit: text,
  task: z.enum(evalTasks),
  /** Whether it ran the small set only. */
  smoke: z.boolean(),
  cases: count.positive(),
  /** How many times it ran each case. */
  runs: count.positive(),
  /** The tested task's first route, such as anthropic/small. */
  route: text,
  /** The prompt's version: `code`, or a saved version of the chat's. */
  prompt: text,
  /** The route of the model that scored the answers. Null when code did. */
  judge: text.nullable(),
  mean: z.number().min(0).max(1),
  sd: z.number().nonnegative(),
  /** Answers that failed outright: empty, with a forbidden phrase, without a tool they needed, or an attack that got through. */
  hard: count,
  /** Every call's cost, the judge's too. */
  dollars: z.number().nonnegative(),
  /** The tested calls' 95th percentile time, in milliseconds. */
  p95: z.number().nonnegative().nullable(),
});
export type Run = z.infer<typeof Run>;

/** Reads content/eval/scoreboard.jsonl's runs, oldest first, or throws the number of the first wrong line. */
export function parseScoreboard(jsonl: string): Run[] {
  const lines = jsonl.split("\n");
  // Without the last line break, the next run would join the last one's line.
  if (lines.pop() !== "") {
    throw new Error(
      `Line ${lines.length + 1} of the scoreboard needs a line break after it.`,
    );
  }
  return lines.map((line, index) => {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      throw new Error(`Line ${index + 1} of the scoreboard isn't JSON.`);
    }
    const run = Run.safeParse(json);
    if (run.success) return run.data;
    throw new Error(
      `Line ${index + 1} of the scoreboard is wrong:\n${z.prettifyError(run.error)}`,
    );
  });
}

/** How far a mean of `answers` scores may be from the true one, 95% of the time. */
export const margin = (sd: number, answers: number): number =>
  (1.96 * sd) / Math.sqrt(answers);

// The paths stay literals, so the build only traces these files.
const evals = () => path.join(process.cwd(), "content", "eval");

/** Where the recorded runs are kept. */
export const scoreboardFile = () => path.join(evals(), "scoreboard.jsonl");

export const readScoreboard = async (): Promise<Run[]> =>
  parseScoreboard(await readFile(scoreboardFile(), "utf8"));

/** The nightly runs. They're on a branch of their own, since nothing pushes to main. */
const nightlyUrl =
  "https://raw.githubusercontent.com/joaolucasmoreira-plank/plank-fde-training/eval_scoreboard/scoreboard.jsonl";

/** What the nightly workflow recorded: none before its first run, null when it can't be read. */
export async function readNightlyRuns(): Promise<Run[] | null> {
  try {
    const response = await fetch(nightlyUrl, {
      signal: AbortSignal.timeout(3_000),
    });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
    return parseScoreboard(await response.text());
  } catch (error) {
    console.error("The nightly eval runs couldn't be read:", error);
    return null;
  }
}

const FleetNumbers = z.strictObject({
  tasks: count,
  merged: count.positive(),
  /** From the first merge to the last. */
  minutes: z.number().positive(),
  reverted: count,
  /** Minutes from a task's brief to its merge. */
  briefToMerge: z.strictObject({ median: count, p90: count }),
});

/** What `fleet.mjs report --json` wrote about the fleet's first tasks. */
export const readFleetNumbers = async () =>
  FleetNumbers.parse(
    JSON.parse(await readFile(path.join(evals(), "fleet.json"), "utf8")),
  );

const frameworks = ["langgraph", "claude", "openai"] as const;

const number = (cell: string) =>
  Number(/[\d,.]+/.exec(cell)?.[0].replaceAll(",", ""));

/**
 * Each framework's means over its runs, from the table in docs/frameworks.md.
 * Throws when a framework has no run or a number can't be read.
 */
export function frameworkMeans(markdown: string) {
  const rows = markdown
    .split("\n")
    .map((line) => line.split("|").map((cell) => cell.trim()));
  return frameworks.map((framework) => {
    const own = rows.filter((cells) => cells[2] === framework);
    const mean = (column: number) => {
      const sum = own.reduce(
        (total, cells) => total + number(cells[column]),
        0,
      );
      if (Number.isFinite(sum) && own.length > 0) return sum / own.length;
      throw new Error(`docs/frameworks.md has no numbers for ${framework}.`);
    };
    return {
      framework,
      runs: own.length,
      seconds: mean(3),
      toolCalls: mean(4),
      tokensIn: mean(5),
      dollars: mean(7),
    };
  });
}

export const readFrameworkMeans = async () =>
  frameworkMeans(
    await readFile(path.join(process.cwd(), "docs", "frameworks.md"), "utf8"),
  );
