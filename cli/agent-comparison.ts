// How `pnpm compare:agents` answers each case with every design, scores the
// reports and applies the rule below. Plain functions, so tests run them with
// scripted designs. Both files go once the rule has picked a design.

import type { LanguageModel } from "ai";

import { judge, noiseOf, stats, type Golden } from "../src/lib/eval.ts";
import { cell } from "./extraction-eval.ts";
import { settled } from "./golden.ts";

/*
The rule, written before the run:

1. A design's score is the mean over the cases. A run that ends without a
   report scores 0, since the app saves nothing then.
2. Noise is noiseOf, the evals' own margin, with the larger spread of the 2
   designs compared.
3. Every design within noise of the best score is a candidate, and the
   cheapest candidate wins.
4. When the winner costs more than a design it beat, both numbers go to a
   person, who decides.
*/

export type Design = {
  name: string;
  investigate(
    question: string,
  ): Promise<{ text: string; report?: string; dollars: number }>;
};

type Answer = { score: number; reason: string; dollars: number; ms: number };

export type Result = {
  name: string;
  mean: number;
  sd: number;
  /** Dollars and seconds a question, without the judge's. */
  dollars: number;
  seconds: number;
};

/** The design the rule picks, and the cheaper ones it beat, for a person to weigh. */
export function decide(
  results: readonly Result[],
  cases: number,
): { winner: Result; cheaper: Result[] } {
  const best = results.reduce((a, b) => (b.mean > a.mean ? b : a));
  const winner = results
    .filter(
      ({ mean, sd }) =>
        best.mean - mean <= noiseOf(Math.max(sd, best.sd), cases),
    )
    .reduce((a, b) => (b.dollars < a.dollars ? b : a));
  return {
    winner,
    cheaper: results.filter(({ dollars }) => dollars < winner.dollars),
  };
}

const figures = (score: number, dollars: number, seconds: number) =>
  `${score.toFixed(2)}, $${dollars.toFixed(4)}, ${seconds.toFixed(0)} s`;

export type CompareOptions = {
  cases: readonly Golden[];
  designs: readonly Design[];
  judgeModel: LanguageModel;
  /** Throws when no more cases may start, such as when the money is spent. */
  check(): Promise<void>;
  print(line: string): void;
};

/** How many cases run at once; each one's designs answer in turn. */
const atOnce = 4;

/** Answers every case with every design, printing a row per case, then the means. */
export async function compareAgents({
  cases,
  designs,
  judgeModel,
  check,
  print,
}: CompareOptions): Promise<Result[]> {
  print(`| Case | ${designs.map(({ name }) => name).join(" | ")} |`);
  print(`| --- |${" --- |".repeat(designs.length)}`);
  const answers: Answer[][] = [];
  const reasons: string[] = [];
  for (let start = 0; start < cases.length; start += atOnce) {
    await check();
    const batch = cases.slice(start, start + atOnce);
    const rows = await settled(
      batch.map(async (golden) => {
        const row: Answer[] = [];
        for (const design of designs) {
          const began = performance.now();
          const { text, report, dollars } = await design.investigate(
            golden.question,
          );
          const ms = performance.now() - began;
          const { score, reason } =
            report === undefined
              ? { score: 0, reason: "It ended without a report." }
              : await judge(golden, { text, called: [] }, judgeModel);
          row.push({ score, reason, dollars, ms });
        }
        return row;
      }),
    );
    for (const [index, row] of rows.entries()) {
      const { id } = batch[index];
      answers.push(row);
      print(
        `| ${id} | ${row.map(({ score, dollars, ms }) => figures(score, dollars, ms / 1000)).join(" | ")} |`,
      );
      for (const [which, { score, reason }] of row.entries()) {
        if (score < 1) {
          reasons.push(
            `- ${id}, ${designs[which].name}, ${score.toFixed(2)}: ${cell(reason)}`,
          );
        }
      }
    }
  }
  const results = designs.map(({ name }, which) => {
    const own = answers.map((row) => row[which]);
    return {
      name,
      ...stats(own.map(({ score }) => score)),
      dollars: stats(own.map(({ dollars }) => dollars)).mean,
      seconds: stats(own.map(({ ms }) => ms)).mean / 1000,
    };
  });
  print("");
  for (const { name, mean, sd, dollars, seconds } of results) {
    print(
      `${name}: score ${mean.toFixed(2)} (SD ${sd.toFixed(2)}), $${dollars.toFixed(4)} and ${seconds.toFixed(1)} s a question`,
    );
  }
  print(`\nUnder 1:\n${reasons.join("\n") || "- none"}`);
  return results;
}
