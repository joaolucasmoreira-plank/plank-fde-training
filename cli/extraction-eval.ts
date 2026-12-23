// How `pnpm extract:eval` prints the extraction engine's scores: a Markdown
// row per labeled document, then the total. Plain functions, so tests run
// them with a scripted model and fake documents, without Chrome.

import {
  scoreDocument,
  type Label,
  type Score,
} from "../src/lib/eval-documents.ts";
import type { DocumentModels, Source } from "../src/lib/extract.ts";
import type { Usage } from "../src/lib/models.ts";

export type EvalOptions = {
  labels: Record<string, Label>;
  /** Each document as the model reads it. */
  sources: Record<string, Source>;
  models: DocumentModels;
  spent?: Usage[];
  /** Each line of the table, as it's ready. */
  print: (line: string) => void;
};

/** A table cell: one line, with its pipes escaped. */
export const cell = (text: string) =>
  text.replace(/\s+/g, " ").replace(/\|/g, "\\|");

export const tableHeader = [
  "| Document | Kind | Fields right | Wrong |",
  "| --- | --- | --- | --- |",
];

export function formatRow({
  name,
  expected,
  answer,
  told,
  right,
  scored,
  wrong,
}: Score) {
  // The confidence shows when it's the answer's own kind; a kind refused
  // for its low confidence shows as none, with the answer under Wrong.
  const said =
    told === null
      ? "no answer"
      : told === answer?.kind
        ? `${told} ${answer.confidence.toFixed(2)}`
        : told;
  const kind = told === expected ? said : `${said} (expected ${expected})`;
  return `| ${cell(name)} | ${kind} | ${right}/${scored} | ${cell(wrong) || "-"} |`;
}

export function formatTotal(scores: Score[]): string {
  const real = scores.filter((s) => s.expected !== "none");
  const other = scores.filter((s) => s.expected === "none");
  const kindsRight = real.filter((s) => s.told === s.expected).length;
  const refused = other.filter((s) => s.told === "none").length;
  const right = scores.reduce((sum, s) => sum + s.right, 0);
  const scored = scores.reduce((sum, s) => sum + s.scored, 0);
  const percent = scored === 0 ? 0 : Math.round((right / scored) * 100);
  return `${kindsRight} of ${real.length} kinds right; ${refused} of ${other.length} refused; ${right} of ${scored} fields right (${percent}%)`;
}

/** Scores the documents one after another, printing a row for each, then the total. */
export async function runEval({
  labels,
  sources,
  models,
  spent = [],
  print,
}: EvalOptions): Promise<Score[]> {
  tableHeader.forEach((line) => print(line));
  const scores: Score[] = [];
  for (const [name, label] of Object.entries(labels)) {
    const score = await scoreDocument(
      name,
      label,
      sources[name],
      models,
      spent,
    );
    scores.push(score);
    print(formatRow(score));
  }
  print("");
  print(formatTotal(scores));
  return scores;
}
