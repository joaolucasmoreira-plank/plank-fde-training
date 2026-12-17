// How `pnpm extract:eval` scores the extraction engine: the labels in
// content/eval/documents/expected.json, the comparison of each field and
// the Markdown table. Plain functions, so tests run them with a scripted
// model and fake documents, without Chrome.

import type { LanguageModel } from "ai";
import { z } from "zod";

import { kinds, schemas, type Kind } from "../src/lib/document-model.ts";
import {
  BadAnswerError,
  classify,
  extract,
  type Source,
  type Usage,
} from "../src/lib/extract.ts";

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Text compared regardless of case and spacing. */
const plain = (value: string) =>
  value.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Whether the model's value counts as the expected one. Numbers, dates and
 * choices match exactly; text matches regardless of case and spacing, and
 * when one holds the other, so "Harbor Light Electrical" matches "Accounts
 * receivable, Harbor Light Electrical"; a list matches with the same items
 * in any order; an object matches on the keys the expected one names; a
 * null matches only a null.
 */
export function same(expected: unknown, actual: unknown): boolean {
  if (expected === null || actual === null) return expected === actual;
  if (typeof expected === "string") {
    if (typeof actual !== "string") return false;
    if (isDate(expected) || isDate(actual)) return expected === actual;
    const [a, b] = [plain(expected), plain(actual)];
    return (
      a === b || (a !== "" && b !== "" && (a.includes(b) || b.includes(a)))
    );
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      return false;
    }
    // Each expected item takes its own actual one, so a repeated item
    // can't match the same answer twice. An item may take one an earlier
    // item holds when that one can move to another (a one-to-one matching),
    // so the order of the model's list never changes the result.
    const holder: (number | undefined)[] = actual.map(() => undefined);
    const place = (item: number, seen: Set<number>): boolean =>
      actual.some((candidate, index) => {
        if (seen.has(index) || !same(expected[item], candidate)) return false;
        seen.add(index);
        const other = holder[index];
        if (other !== undefined && !place(other, seen)) return false;
        holder[index] = item;
        return true;
      });
    return expected.every((_, item) => place(item, new Set()));
  }
  if (typeof expected === "object") {
    if (typeof actual !== "object" || Array.isArray(actual)) return false;
    return Object.entries(expected).every(([key, value]) =>
      same(value, (actual as Record<string, unknown>)[key]),
    );
  }
  return expected === actual;
}

/** One labeled document: its kind and the fields to check, by their names in the kind's schema. */
const Label = z.strictObject({
  kind: z.enum(kinds),
  fields: z.record(z.string(), z.json()),
});

export type Label = z.infer<typeof Label>;

/** The fewest fields each document checks. */
export const minFields = 3;

/**
 * Reads expected.json against the documents on disk, by name without the
 * extension: each needs a label, each label a document, and each label at
 * least `minFields` fields its kind's schema has. Throws what's wrong.
 */
export function parseExpected(
  json: unknown,
  documents: string[],
): Record<string, Label> {
  return z
    .record(z.string(), Label)
    .superRefine((labels, ctx) => {
      for (const name of documents) {
        if (!(name in labels)) {
          ctx.addIssue({ code: "custom", message: `${name} has no label.` });
        }
      }
      for (const [name, { kind, fields }] of Object.entries(labels)) {
        if (!documents.includes(name)) {
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: `${name} is labeled, but there's no such document.`,
          });
        }
        const names = Object.keys(fields);
        if (names.length < minFields) {
          ctx.addIssue({
            code: "custom",
            path: [name, "fields"],
            message: `Check at least ${minFields} fields, not ${names.length}.`,
          });
        }
        for (const field of names) {
          if (!(field in schemas[kind].shape)) {
            ctx.addIssue({
              code: "custom",
              path: [name, "fields", field],
              message: `${kind} has no field ${field}.`,
            });
          }
        }
      }
    })
    .parse(json);
}

/** How one document scored. */
export type Score = {
  name: string;
  expected: Kind;
  /** The kind the model told, or null when it didn't answer one. */
  told: Kind | null;
  right: number;
  scored: number;
  /** The fields that didn't match, or why none could be read. */
  wrong: string;
};

export type EvalOptions = {
  labels: Record<string, Label>;
  /** The document as the model reads it, for its expected kind. */
  render: (name: string, kind: Kind) => Promise<Source>;
  model: LanguageModel;
  spent?: Usage[];
  /** Each line of the table, as it's ready. */
  print: (line: string) => void;
};

/** A table cell: one line, with its pipes escaped. */
const cell = (text: string) => text.replace(/\s+/g, " ").replace(/\|/g, "\\|");

export const tableHeader = [
  "| Document | Kind | Fields right | Wrong |",
  "| --- | --- | --- | --- |",
];

export function formatRow({
  name,
  expected,
  told,
  right,
  scored,
  wrong,
}: Score) {
  const kind =
    told === expected ? told : `${told ?? "none"} (expected ${expected})`;
  return `| ${cell(name)} | ${kind} | ${right}/${scored} | ${cell(wrong) || "-"} |`;
}

export function formatTotal(scores: Score[]): string {
  const kindsRight = scores.filter((s) => s.told === s.expected).length;
  const right = scores.reduce((sum, s) => sum + s.right, 0);
  const scored = scores.reduce((sum, s) => sum + s.scored, 0);
  const percent = scored === 0 ? 0 : Math.round((right / scored) * 100);
  return `${kindsRight} of ${scores.length} kinds right; ${right} of ${scored} fields right (${percent}%)`;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Tells each document's kind, then extracts it with the expected kind's
 * schema, so a wrong kind still scores its fields, and prints a row for
 * each, one after another, then the total. A document the model can't
 * read into the schema scores 0, with the reason in its row.
 */
export async function runEval({
  labels,
  render,
  model,
  spent = [],
  print,
}: EvalOptions): Promise<Score[]> {
  tableHeader.forEach((line) => print(line));
  const scores: Score[] = [];
  for (const [name, { kind, fields }] of Object.entries(labels)) {
    const source = await render(name, kind);
    // A kind the model couldn't tell still lets the fields score, and the
    // row says why.
    let told: Kind | null = null;
    let why = "";
    try {
      told = await classify(source, model, { spent });
    } catch (error) {
      if (!(error instanceof BadAnswerError)) throw error;
      why = `Kind: ${message(error)}`;
    }
    const checks = Object.entries(fields);
    let score: Score;
    try {
      const { data } = await extract(source, schemas[kind], model, { spent });
      const record = data as Record<string, unknown>;
      const wrong = checks
        .filter(([field, value]) => !same(value, record[field]))
        .map(([field]) => field);
      score = {
        name,
        expected: kind,
        told,
        right: checks.length - wrong.length,
        scored: checks.length,
        wrong: [why, wrong.join(", ")].filter(Boolean).join("; "),
      };
    } catch (error) {
      if (!(error instanceof BadAnswerError)) throw error;
      score = {
        name,
        expected: kind,
        told,
        right: 0,
        scored: checks.length,
        wrong: [why, message(error)].filter(Boolean).join("; "),
      };
    }
    scores.push(score);
    print(formatRow(score));
  }
  print("");
  print(formatTotal(scores));
  return scores;
}
