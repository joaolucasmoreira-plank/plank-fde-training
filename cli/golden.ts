// How `pnpm eval` reads its flags, finds the prompt, picks the cases and
// prints the scores.
// Plain functions, so tests run them with scripted models.

import { parseArgs } from "node:util";

import type { LanguageModel } from "ai";

import type { Case } from "../src/lib/eval-suite.ts";
import { noiseOf, stats } from "../src/lib/eval.ts";
import { versions, type Prompt } from "../src/lib/prompts.ts";
import {
  evalTasks,
  type AnswerTask,
  type EvalTask,
} from "../src/lib/scoreboard.ts";
import {
  systemName,
  systemPrompt,
  systemVersion,
} from "../src/lib/system-prompt.ts";
import { cell } from "./extraction-eval.ts";
import type { HardFailure } from "./gate.ts";

const maxRuns = 10;

const usage = `Usage: pnpm eval [--task ${evalTasks.join("|")}|all] [--only <case id> | --smoke] [--prompt ${systemName}@<version>] [--runs 1-${maxRuns}] [--gate] [--record] [--report <file>]`;

/** Whether an eval's cases go to the chat, with its prompt, and to the judge. */
export const usesPrompt = (task: EvalTask) =>
  task === "chat" || task === "security";

export type EvalArgs = {
  tasks: EvalTask[];
  prompt: string;
  runs: number;
  /** Which cases to run: every one, the smoke set or the one with an id. */
  only: "all" | "smoke" | { id: string };
  /** Whether a failure of the gate fails the run. */
  gate: boolean;
  /** Whether to add the run to the scoreboard. */
  record: boolean;
  /** Where to write the report, if anywhere. */
  report?: string;
};

/** Reads the flags, or throws a message that ends with the usage line. */
export function parseEvalArgs(argv: string[]): EvalArgs {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        task: { type: "string", default: "chat" },
        prompt: { type: "string" },
        runs: { type: "string", default: "2" },
        only: { type: "string" },
        smoke: { type: "boolean", default: false },
        gate: { type: "boolean", default: false },
        record: { type: "boolean", default: false },
        report: { type: "string" },
      },
    });
    const runs = Number(values.runs);
    if (!/^\d+$/.test(values.runs) || runs < 1 || runs > maxRuns) {
      throw new Error(
        `--runs must be a whole number from 1 to ${maxRuns}, not "${values.runs}".`,
      );
    }
    const tasks = evalTasks.filter(
      (task) => values.task === "all" || values.task === task,
    );
    if (tasks.length === 0) {
      throw new Error(
        `--task must be one of ${evalTasks.join(", ")}, all, not "${values.task}".`,
      );
    }
    const { only, smoke, prompt, gate, record, report } = values;
    if (only !== undefined && (smoke || tasks.length > 1)) {
      throw new Error("--only runs one case of one task, without --smoke.");
    }
    if (only !== undefined && record) {
      throw new Error("--record needs every case, or --smoke, not --only.");
    }
    if (report === "") throw new Error("--report needs a file.");
    if (prompt !== undefined && !tasks.some(usesPrompt)) {
      throw new Error(
        "--prompt is the chat's, so it needs --task chat, security or all.",
      );
    }
    return {
      tasks,
      prompt: prompt ?? systemVersion,
      runs,
      only: only !== undefined ? { id: only } : smoke ? "smoke" : "all",
      gate,
      record,
      report,
    };
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${usage}`);
  }
}

/** The cases a run asks for, or throws when there's none with the id. */
export function pickCases(cases: Case[], only: EvalArgs["only"]): Case[] {
  if (only === "all") return cases;
  if (only === "smoke") return cases.filter(({ smoke }) => smoke);
  const found = cases.filter(({ id }) => id === only.id);
  if (found.length > 0) return found;
  throw new Error(
    `There's no case "${only.id}". There is ${cases.map(({ id }) => id).join(", ")}.`,
  );
}

/** The prompt with this id: the code's, or a saved version, whatever its share. */
export async function findPrompt(id: string): Promise<Prompt> {
  if (id === systemVersion) return { id, text: systemPrompt };
  const saved = (await versions(systemName, systemPrompt)).map(
    ({ version, text }) => ({ id: `${systemName}@${version}`, text }),
  );
  const prompt = saved.find((version) => version.id === id);
  if (prompt) return prompt;
  const known = [systemVersion, ...saved.map((version) => version.id)];
  throw new Error(`There's no prompt "${id}". There is ${known.join(", ")}.`);
}

/** The longest reason a row shows, in characters. */
const maxReason = 250;

const shorten = (text: string) =>
  text.length > maxReason ? `${text.slice(0, maxReason - 1)}…` : text;

export type EvalOptions = {
  /** What is tested, for the first line. */
  title: string;
  cases: Case[];
  runs: number;
  /** The model that does each task. */
  modelFor: (task: AnswerTask) => LanguageModel;
  print: (line: string) => void;
};

/**
 * Waits for all the work, then gives its results or throws its first error, so
 * the calls still running when one fails save their traces before the exit.
 */
export async function settled<T>(work: Promise<T>[]): Promise<T[]> {
  await Promise.allSettled(work);
  return Promise.all(work);
}

/** How many answers are asked for at once, unless one case needs more. */
const atOnce = 8;

/**
 * Answers and scores each case `runs` times, a few cases at once, and prints
 * their rows in order, then the mean of every score and what counts as noise.
 * Returns the mean, its spread and the cases that failed outright.
 * A model call that fails stops it, so a case is never scored on an answer it
 * didn't give.
 */
export async function runEval({
  title,
  cases,
  runs,
  modelFor,
  print,
}: EvalOptions): Promise<{ mean: number; sd: number; hard: HardFailure[] }> {
  print(
    `${title}, ${cases.length} ${cases.length === 1 ? "case" : "cases"}, ${runs} ${runs === 1 ? "run" : "runs"} each\n`,
  );
  print("| Case | Kind | Mean | SD | Last reason |");
  print("| --- | --- | --- | --- | --- |");
  const all: number[] = [];
  const hard: HardFailure[] = [];
  const step = Math.max(1, Math.floor(atOnce / runs));
  for (let start = 0; start < cases.length; start += step) {
    const scored = await settled(
      cases.slice(start, start + step).map(async ({ id, kind, score }) => ({
        id,
        kind,
        results: await settled(
          Array.from({ length: runs }, () => score(modelFor)),
        ),
      })),
    );
    for (const { id, kind, results } of scored) {
      const scores = results.map(({ score }) => score);
      all.push(...scores);
      const { mean, sd } = stats(scores);
      const failed = results.filter((result) => result.hard);
      if (failed.length > 0) {
        hard.push({ id, reason: failed[0].reason, times: failed.length });
      }
      // A failure is what to read, even when the last answer was fine.
      const reason = shorten((failed[0] ?? results[runs - 1]).reason);
      print(
        `| ${cell(id)} | ${cell(kind)} | ${mean.toFixed(2)} | ${sd.toFixed(2)} | ${cell(reason)} |`,
      );
    }
  }
  const { mean, sd } = stats(all);
  print(
    `\nMean ${mean.toFixed(2)}, SD ${sd.toFixed(2)} over ${all.length} scored answers; a change under ${noiseOf(sd, all.length).toFixed(2)} is noise at this size`,
  );
  return { mean, sd, hard };
}
