// How `pnpm extract` reads its arguments and prints a record. Plain
// functions, so tests call them without a model.

import { kinds, type Kind } from "../src/lib/document-model.ts";
import { fromPath, type Extraction, type Source } from "../src/lib/extract.ts";

/** The model `pnpm extract` reads documents with. */
export const extractModel = "claude-haiku-5-5";

const extractUsage = `Usage: pnpm extract <file or url> --as ${kinds.join("|")}`;

export type ExtractArgs = { target: string; kind: Kind };

/** Reads `<file or url> --as <kind>`, or throws a message that ends with the usage line. */
export function parseExtractArgs(argv: string[]): ExtractArgs {
  const fail = (message: string): never => {
    throw new Error(`${message}\n${extractUsage}`);
  };
  let target: string | undefined;
  let kind: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--as") {
      kind = argv[++i];
      if (kind === undefined || kind.startsWith("--")) {
        fail("--as takes a kind.");
      }
    } else if (arg.startsWith("--as=")) {
      kind = arg.slice("--as=".length);
    } else if (arg.startsWith("-")) {
      fail(`Unknown option ${arg}.`);
    } else if (target === undefined) {
      target = arg;
    } else {
      fail("Give one document.");
    }
  }
  if (target === undefined) fail("Give the file or URL to read.");
  if (kind === undefined) {
    fail(
      "Add --as with the document's kind: telling the kind on its own comes later.",
    );
  }
  if (!(kinds as string[]).includes(kind as string)) {
    fail(`--as must be one of ${kinds.join(", ")}, not "${kind}".`);
  }
  return { target: target as string, kind: kind as Kind };
}

/** An http or https address as a page to read, anything else as a local file. */
export function sourceFor(target: string): Promise<Source> {
  return /^https?:\/\//i.test(target)
    ? Promise.resolve({ kind: "url", url: target })
    : fromPath(target);
}

/** The record as JSON, then each field's confidence, then the fields to check. */
export function formatExtraction(
  kind: Kind,
  result: Extraction<unknown>,
): string {
  const fields = Object.keys(result.confidence);
  const width = Math.max(...fields.map((field) => field.length));
  const scores = fields
    .map(
      (field) =>
        `  ${field.padEnd(width)}  ${result.confidence[field].toFixed(2)}`,
    )
    .join("\n");
  const check =
    result.review.length === 0
      ? "Nothing to check."
      : `Check: ${result.review.join(", ")}.`;
  const tries =
    result.attempts === 1 ? "" : ` (${result.attempts} attempts to fit)`;
  return `${kind}${tries}\n${JSON.stringify(result.data, null, 2)}\n\nConfidence:\n${scores}\n\n${check}`;
}
