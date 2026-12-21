// How `pnpm browse` reads its arguments and prints a run. Plain functions,
// so tests call them without a browser or a model.

import { fileURLToPath } from "node:url";

import {
  defaultMaxSteps,
  describeStep,
  maxMaxSteps,
  type BrowseResult,
  type BrowseStep,
} from "../src/lib/browse.ts";
import { findModel, requestCost } from "../src/lib/models.ts";
import { printable } from "./commands.ts";

/** The model `pnpm browse` looks at screenshots with. */
export const browseModel = "claude-haiku-5-5";

export const browseUsage = `Usage: pnpm browse --start <url> [--steps n] "<task>"  (n from 1 to ${maxMaxSteps}, ${defaultMaxSteps} by default)`;

export type BrowseArgs = {
  /** An http or https address to start at. */
  start: string;
  /** A local file to serve and start at, when --start is a file: URL. */
  file?: string;
  task: string;
  steps: number;
};

/** Reads `--start <url> [--steps n] "<task>"`, or throws a message that ends with the usage line. */
export function parseBrowseArgs(argv: string[]): BrowseArgs {
  const fail = (message: string): never => {
    throw new Error(`${message}\n${browseUsage}`);
  };
  let start: string | undefined;
  let task: string | undefined;
  let steps = defaultMaxSteps;
  const value = (i: number, name: string): [string, number] => {
    const arg = argv[i];
    if (arg.startsWith(`${name}=`)) return [arg.slice(name.length + 1), i];
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      fail(`${name} takes a value.`);
    }
    return [next as string, i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--start" || arg.startsWith("--start=")) {
      [start, i] = value(i, "--start");
    } else if (arg === "--steps" || arg.startsWith("--steps=")) {
      let raw: string;
      [raw, i] = value(i, "--steps");
      if (!/^\d+$/.test(raw)) fail("--steps takes a whole number.");
      steps = Number(raw);
      if (steps < 1 || steps > maxMaxSteps) {
        fail(`--steps must be from 1 to ${maxMaxSteps}.`);
      }
    } else if (arg.startsWith("-")) {
      fail(`Unknown option ${arg}.`);
    } else if (task === undefined) {
      task = arg;
    } else {
      fail("Give the task as one quoted argument.");
    }
  }
  if (start === undefined) fail("Give the address to start at with --start.");
  if (task === undefined || task.trim() === "") fail("Give the task.");
  let url: URL;
  try {
    url = new URL(start as string);
  } catch {
    return fail(`${start} isn't an address.`);
  }
  if (url.protocol === "file:") {
    return {
      start: start as string,
      file: fileURLToPath(url),
      task: task as string,
      steps,
    };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    fail("--start must be an http, https or file address.");
  }
  return { start: url.href, task: task as string, steps };
}

/** How the run ended, then its tokens and dollars, for stderr. */
export function formatBrowseReport(result: BrowseResult): string {
  const model = findModel(browseModel);
  // Priced step by step, since each step is its own request.
  let dollars = 0;
  if (model !== undefined) {
    for (const step of result.steps) dollars += requestCost(model, step);
  }
  const cost = model === undefined ? "cost unknown" : `$${dollars.toFixed(4)}`;
  const ending =
    result.outcome === "done"
      ? "Done"
      : result.outcome === "gave_up"
        ? "Gave up"
        : "Stopped";
  return `${ending} after ${result.steps.length} ${result.steps.length === 1 ? "step" : "steps"}, ${result.inputTokens.toLocaleString("en-US")} tokens in and ${result.outputTokens.toLocaleString("en-US")} out, ${cost} on ${browseModel}.`;
}

// A page can steer the model's words and the errors that quote it, so what
// reaches the terminal shows control characters as \u escapes. The history the
// model reads stays as describeStep writes it.

/** One step, for stderr as it happens. */
export const stepLine = (step: BrowseStep): string =>
  printable(describeStep(step));

/** The result of done or the reason of give_up, for stdout: its line breaks stay. */
export const resultLine = (result: string): string =>
  printable(result, { keepLines: true });

/** An error that ends the run, for stderr. */
export const stoppedLine = (error: unknown): string =>
  printable(
    `The run stopped: ${error instanceof Error ? error.message : String(error)}`,
  );
