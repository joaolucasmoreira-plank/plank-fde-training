// What `pnpm eval` makes of its scores: whether the gate passes, a warning
// when a task got worse, and the report. Plain functions, so tests can call
// them.

import { noiseOf } from "../src/lib/eval.ts";
import { margin, type Run } from "../src/lib/scoreboard.ts";

/** The least a task's mean may be: under it, whole kinds of case are failing. */
export const floor = 0.7;

/** What averaging decimals may take off a mean: 20 scores of 0.7 come to a hair under it. */
const dust = 1e-9;

export type HardFailure = {
  id: string;
  reason: string;
  /** How many of the case's answers failed. */
  times: number;
};

export type Result = {
  run: Run;
  hard: HardFailure[];
  /** Calls another model answered because the first was down. */
  fallbacks: number;
  /** Calls whose trace wasn't saved, or has no price. */
  uncounted: number;
};

/** The last recorded run a new one can be compared with: the same task, size and judge. */
export const lastLike = (recorded: Run[], run: Run): Run | undefined =>
  recorded.findLast((other) =>
    (["task", "smoke", "cases", "runs", "judge"] as const).every(
      (field) => other[field] === run[field],
    ),
  );

/** Why the gate fails, a line each. None when it passes. */
export const failures = (results: Result[]): string[] =>
  results.flatMap(({ run, hard }) => [
    ...hard.map(
      ({ id, reason, times }) =>
        `${run.task}, ${id}: ${reason} (${times} of ${run.runs} answers)`,
    ),
    ...(run.mean < floor - dust
      ? [`${run.task}: the mean, ${run.mean.toFixed(3)}, is under ${floor}.`]
      : []),
  ]);

/** What to look at, though it fails nothing. */
export const warnings = (results: Result[], recorded: Run[]): string[] =>
  results.flatMap(({ run, fallbacks, uncounted }) => {
    const last = lastLike(recorded, run);
    const change = noiseOf(run.sd, run.cases * run.runs);
    return [
      ...(last && last.mean - run.mean > change
        ? [
            `${run.task} fell from ${last.mean.toFixed(2)} (${last.commit}) to ${run.mean.toFixed(2)}, more than the ${change.toFixed(2)} that is noise at this size.`,
          ]
        : []),
      ...(fallbacks > 0
        ? [
            `${run.task}: ${fallbacks} ${fallbacks === 1 ? "call was" : "calls were"} answered by a fallback, so the scores aren't all ${run.route}'s.`,
          ]
        : []),
      ...(uncounted > 0
        ? [
            `${run.task}: ${uncounted} of its calls ${uncounted === 1 ? "wasn't" : "weren't"} saved with a price, so it cost more than this says.`,
          ]
        : []),
    ];
  });

/** The run as Markdown, for a pull request's comment. Ends with PASS, or FAIL and why. */
export function report(results: Result[], recorded: Run[]): string {
  const failed = failures(results);
  const warned = warnings(results, recorded);
  return [
    `## Evals on ${results[0].run.commit}`,
    "",
    "| Task | Cases | Mean | Last recorded | Hard failures | Spend | p95 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...results.map(({ run }) => {
      const last = lastLike(recorded, run);
      return `| ${[
        run.task,
        `${run.cases} × ${run.runs}${run.smoke ? " smoke" : ""}`,
        `${run.mean.toFixed(2)} ± ${margin(run.sd, run.cases * run.runs).toFixed(2)}`,
        last ? last.mean.toFixed(2) : "none",
        run.hard,
        `$${run.dollars.toFixed(3)}`,
        run.p95 === null ? "" : `${Math.round(run.p95)} ms`,
      ].join(" | ")} |`;
    }),
    "",
    ...warned.flatMap((line) => [`Warning: ${line}`, ""]),
    ...(failed.length === 0
      ? ["**PASS**"]
      : [
          "**FAIL**",
          "", // As code, since a reason can quote a model: no link or @name works.
          ...failed.map((line) => `- \`${line.replaceAll("`", "'")}\``),
        ]),
    "",
  ].join("\n");
}
