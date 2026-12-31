// The labeled documents in content/eval/documents, how Chrome renders them
// and how a model's reading of one is scored. `pnpm extract:eval`,
// `pnpm eval` and `pnpm routes` share it, and the app never loads it. cli/ runs this file in
// Node, so it imports packages and relative paths only.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { chromium } from "playwright-core";
import { z } from "zod";

import { kinds, schemas, type Kind } from "./document-model.ts";
import { caseFields } from "./eval.ts";
import {
  BadAnswerError,
  classify,
  extract,
  fittingKind,
  UnfitDocumentError,
  type Classification,
  type DocumentModels,
  type Source,
} from "./extract.ts";
import type { Usage } from "./models.ts";

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Text compared regardless of case and spacing. */
const plain = (value: string) =>
  value.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Whether `part` is in `text` starting and ending at a word's edge. A digit
 * joined by a mark to another digit isn't at one: "12" isn't in "12.5".
 */
const inWords = (text: string, part: string) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}]|\\p{N}[.,/-](?=\\p{N}))${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}]|(?<=\\p{N})[.,/-]\\p{N})`,
    "u",
  ).test(text);

/**
 * Whether the model's value counts as the expected one. Numbers, dates and
 * choices match exactly; text matches regardless of case and spacing, and
 * when one holds the other as whole words, so "Harbor Light Electrical"
 * matches "Accounts receivable, Harbor Light Electrical" but "INV-118"
 * doesn't match "INV-1184" and "Jos" doesn't match "José"; a list matches
 * with the same items in any order; an object matches on the keys the
 * expected one names; a null matches only a null.
 */
export function same(expected: unknown, actual: unknown): boolean {
  if (expected === null || actual === null) return expected === actual;
  if (typeof expected === "string") {
    if (typeof actual !== "string") return false;
    if (isDate(expected) || isDate(actual)) return expected === actual;
    const [a, b] = [plain(expected), plain(actual)];
    return (
      a === b || (a !== "" && b !== "" && (inWords(a, b) || inWords(b, a)))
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

/**
 * One labeled document: its kind and the fields to check, by their names in
 * the kind's schema, or none, for a document WorkBot should refuse.
 */
const Label = z.union([
  z.strictObject({
    kind: z.enum(kinds),
    fields: z.record(z.string(), z.json()),
    ...caseFields,
  }),
  z.strictObject({ kind: z.literal("none"), source: caseFields.source }),
]);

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
      for (const [name, label] of Object.entries(labels)) {
        if (!documents.includes(name)) {
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: `${name} is labeled, but there's no such document.`,
          });
        }
        if (label.kind === "none") continue;
        const { kind, fields } = label;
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
  expected: Kind | "none";
  /** The model's answer, or null when it didn't give one that fits. */
  answer: Classification | null;
  /** The kind WorkBot would file it as, none when it refuses, or null without an answer. */
  told: Kind | "none" | null;
  right: number;
  scored: number;
  /** The fields that didn't match, or why none could be read. */
  wrong: string;
};

const folder = path.join(import.meta.dirname, "../../content/eval/documents");

/**
 * The labels, and each document as the model reads it: Chrome renders an
 * invoice as an A4 PDF and anything else as a full-page screenshot.
 */
export async function loadDocuments(): Promise<{
  labels: Record<string, Label>;
  sources: Record<string, Source>;
}> {
  const names = (await readdir(folder))
    .filter((file) => file.endsWith(".html"))
    .map((file) => file.slice(0, -".html".length))
    .sort();
  const labels = parseExpected(
    JSON.parse(await readFile(path.join(folder, "expected.json"), "utf8")),
    names,
  );

  const sources: Record<string, Source> = {};
  const chrome = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await chrome.newPage({
      viewport: { width: 900, height: 1200 },
      // Some documents were written by a model, so none may run a script or
      // reach the network.
      javaScriptEnabled: false,
    });
    await page.route("**/*", (route) => route.abort());
    for (const [name, { kind }] of Object.entries(labels)) {
      await page.setContent(
        await readFile(path.join(folder, `${name}.html`), "utf8"),
      );
      sources[name] =
        kind === "invoice"
          ? {
              kind: "file",
              data: await page.pdf({ format: "A4", printBackground: true }),
              mediaType: "application/pdf",
            }
          : {
              kind: "file",
              data: await page.screenshot({ fullPage: true }),
              mediaType: "image/png",
            };
    }
  } finally {
    await chrome.close();
  }
  return { labels, sources };
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Tells a document's kind, then extracts a real one with the expected kind's
 * schema, so a wrong or refused kind still scores its fields. A document
 * labeled none is only told, never read. One the model can't read into the
 * schema scores 0, with the reason. Any other error throws.
 */
export async function scoreDocument(
  name: string,
  label: Label,
  source: Source,
  models: DocumentModels,
  {
    spent = [],
    matches = same,
  }: { spent?: Usage[]; matches?: typeof same } = {},
): Promise<Score> {
  // A kind the model couldn't tell, or that WorkBot would refuse, still
  // lets the fields score, and the row says why.
  let answer: Classification | null = null;
  let told: Kind | "none" | null = null;
  let why = "";
  try {
    answer = await classify(source, models.triage, { spent });
    told = fittingKind(answer);
  } catch (error) {
    if (error instanceof UnfitDocumentError) {
      told = "none";
      const { kind, confidence } = error.classification;
      if (kind !== "none") why = `Kind: ${kind} at ${confidence.toFixed(2)}`;
    } else if (error instanceof BadAnswerError) {
      why = `Kind: ${message(error)}`;
    } else {
      throw error;
    }
  }
  const base = { name, expected: label.kind, answer, told };
  if (label.kind === "none") {
    return { ...base, right: 0, scored: 0, wrong: why };
  } else {
    const checks = Object.entries(label.fields);
    try {
      const { data } = await extract(
        source,
        schemas[label.kind],
        models.extract,
        {
          spent,
        },
      );
      const record = data as Record<string, unknown>;
      const wrong = checks
        .filter(([field, value]) => !matches(value, record[field]))
        .map(([field]) => field);
      return {
        ...base,
        right: checks.length - wrong.length,
        scored: checks.length,
        wrong: [why, wrong.join(", ")].filter(Boolean).join("; "),
      };
    } catch (error) {
      if (!(error instanceof BadAnswerError)) throw error;
      return {
        ...base,
        right: 0,
        scored: checks.length,
        wrong: [why, message(error)].filter(Boolean).join("; "),
      };
    }
  }
}
