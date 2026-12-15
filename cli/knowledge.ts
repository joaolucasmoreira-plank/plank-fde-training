// The plain functions behind pnpm knowledge:index, so tests can call them.

import type { IndexReport } from "../src/lib/knowledge.ts";

/** Reads the command's arguments: only --force, which writes every document again. */
export function parseIndexArgs(args: readonly string[]): { force: boolean } {
  const unknown = args.find((arg) => arg !== "--force");
  if (unknown !== undefined) {
    throw new Error(
      `Unknown argument ${unknown}. Usage: pnpm knowledge:index [--force]`,
    );
  }
  return { force: args.includes("--force") };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What the run did, in one line, saying whether search can compare meanings. */
export function indexLine(report: IndexReport, model?: string): string {
  const what = `Indexed ${plural(report.documents, "document")} in ${plural(report.chunks, "chunk")}`;
  const changes = `${report.indexed} written, ${report.removed} removed`;
  const mode =
    model === undefined
      ? report.embedded
        ? "keeping the stored embeddings, but VOYAGE_API_KEY isn't set: search matches words"
        : "without embeddings (VOYAGE_API_KEY isn't set): search matches words"
      : report.embedded
        ? `with ${model} embeddings: search compares meanings`
        : "but some chunks have no embedding: search matches words";
  return `${what} (${changes}), ${mode}.`;
}
