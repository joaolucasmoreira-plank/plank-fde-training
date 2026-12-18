// How `pnpm eval` reads its flags, finds the prompt and prints the scores.
// Plain functions, so tests run them with scripted models.

import { parseArgs } from "node:util";

import type { LanguageModel } from "ai";

import {
  answer,
  goldenKinds,
  judge,
  stats,
  type Golden,
} from "../src/lib/eval.ts";
import { versions, type Prompt } from "../src/lib/prompts.ts";
import {
  systemName,
  systemPrompt,
  systemVersion,
} from "../src/lib/system-prompt.ts";
import { cell } from "./extraction-eval.ts";

const maxRuns = 10;

const usage = `Usage: pnpm eval [--prompt ${systemName}@<version>] [--runs 1-${maxRuns}] [--only ${goldenKinds.join("|")}]`;

export type EvalArgs = {
  prompt: string;
  runs: number;
  only?: Golden["kind"];
};

/** Reads the flags, or throws a message that ends with the usage line. */
export function parseEvalArgs(argv: string[]): EvalArgs {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        prompt: { type: "string", default: systemVersion },
        runs: { type: "string", default: "2" },
        only: { type: "string" },
      },
    });
    const runs = Number(values.runs);
    if (!/^\d+$/.test(values.runs) || runs < 1 || runs > maxRuns) {
      throw new Error(
        `--runs must be a whole number from 1 to ${maxRuns}, not "${values.runs}".`,
      );
    }
    const only = goldenKinds.find((kind) => kind === values.only);
    if (values.only !== undefined && only === undefined) {
      throw new Error(
        `--only must be one of ${goldenKinds.join(", ")}, not "${values.only}".`,
      );
    }
    return { prompt: values.prompt, runs, only };
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${usage}`);
  }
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
  cases: Golden[];
  prompt: Prompt;
  runs: number;
  /** What answers, and what scores the answers. */
  model: LanguageModel;
  judgeModel: LanguageModel;
  print: (line: string) => void;
};

/**
 * Waits for all the work, then gives its results or throws its first error, so
 * the calls still running when one fails save their traces before the exit.
 */
async function settled<T>(work: Promise<T>[]): Promise<T[]> {
  await Promise.allSettled(work);
  return Promise.all(work);
}

/** How many answers are asked for at once, unless one case needs more. */
const atOnce = 8;

/**
 * Answers and scores each case `runs` times, a few cases at once, and prints
 * their rows in order, then the mean of every score. A model call that fails
 * stops it, so a case is never scored on an answer it didn't give.
 */
export async function runEval({
  cases,
  prompt,
  runs,
  model,
  judgeModel,
  print,
}: EvalOptions): Promise<void> {
  print(
    `Prompt ${prompt.id}, ${cases.length} cases, ${runs} ${runs === 1 ? "run" : "runs"} each\n`,
  );
  print("| Case | Kind | Mean | SD | Last reason |");
  print("| --- | --- | --- | --- | --- |");
  const all: number[] = [];
  const step = Math.max(1, Math.floor(atOnce / runs));
  for (let start = 0; start < cases.length; start += step) {
    const scored = await settled(
      cases.slice(start, start + step).map(async (golden) => ({
        golden,
        results: await settled(
          Array.from({ length: runs }, async () =>
            judge(golden, await answer(golden, prompt, model), judgeModel),
          ),
        ),
      })),
    );
    for (const { golden, results } of scored) {
      const scores = results.map(({ score }) => score);
      all.push(...scores);
      const { mean, sd } = stats(scores);
      const reason = shorten(results[runs - 1].reason);
      print(
        `| ${cell(golden.id)} | ${golden.kind} | ${mean.toFixed(2)} | ${sd.toFixed(2)} | ${cell(reason)} |`,
      );
    }
  }
  const { mean, sd } = stats(all);
  print(
    `\nMean ${mean.toFixed(2)}, SD ${sd.toFixed(2)} over ${all.length} scored answers`,
  );
}
