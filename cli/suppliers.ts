// The supplier schema `pnpm scrape` extracts, how it reads its arguments, and
// how it prints what it found. Plain functions, so tests call them without
// the network or a model.

import { z } from "zod";

import { findModel, requestCost } from "../src/lib/models.ts";
import { maxScrapePages, type Scrape } from "../src/lib/scrape.ts";
import { printable } from "./commands.ts";

/** The model `pnpm scrape` reads pages with. */
export const scrapeModel = "claude-haiku-5-5";

const asWritten = (what: string) =>
  z
    .string()
    .nullable()
    .describe(
      `${what}, copied exactly as the page writes it, or null when the page doesn't say.`,
    );

/** One supplier, each value as its page writes it. */
export const Supplier = z.object({
  name: z
    .string()
    .describe("The supplier's name, copied exactly as the page writes it."),
  hours: asWritten("When the supplier is open"),
  services: asWritten("What the supplier offers"),
  prices: asWritten("What the supplier charges"),
  contact: asWritten("How to reach the supplier: phone, email or address"),
});
export type Supplier = z.infer<typeof Supplier>;

export const scrapeUsage = `Usage: pnpm scrape <url> [--pages n]  (n from 1 to ${maxScrapePages}, 1 by default)`;

export { maxScrapePages };

export type ScrapeArgs = { url: string; pages: number };

/** Reads `<url> [--pages n]`, or throws a message that ends with the usage line. */
export function parseScrapeArgs(argv: string[]): ScrapeArgs {
  const fail = (message: string): never => {
    throw new Error(`${message}\n${scrapeUsage}`);
  };
  let url: string | undefined;
  let pages = 1;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--pages" || arg.startsWith("--pages=")) {
      const value =
        arg === "--pages" ? argv[++i] : arg.slice("--pages=".length);
      if (value === undefined || !/^\d+$/.test(value)) {
        fail("--pages takes a whole number.");
      }
      pages = Number(value);
      if (pages < 1 || pages > maxScrapePages) {
        fail(`--pages must be from 1 to ${maxScrapePages}.`);
      }
    } else if (arg.startsWith("-")) {
      fail(`Unknown option ${arg}.`);
    } else if (url === undefined) {
      url = arg;
    } else {
      fail("Give one address.");
    }
  }
  if (url === undefined) fail("Give the address of a page to scrape.");
  return { url: url as string, pages };
}

/**
 * The records as JSON, for stdout. JSON escapes the controls below U+0020 but
 * not U+007F to U+009F, which some terminals act on: those show as \u escapes
 * too, which parse back to the same characters.
 */
export function formatRecords(result: Scrape<Supplier>): string {
  return printable(JSON.stringify(result.items, null, 2), { keepLines: true });
}

/** An error's message for stderr, its control characters escaped. */
export function printedError(error: unknown): string {
  return printable(error instanceof Error ? error.message : String(error), {
    keepLines: true,
  });
}

/** A line for each page read, then the tokens and dollars, for stderr. */
export function formatReport(result: Scrape<Supplier>): string {
  const lines = result.pages.map((page, index) => {
    const dropped =
      page.dropped > 0 ? `, ${page.dropped} left out for not fitting` : "";
    // The address and the error can come from the page: one line each, with
    // nothing a terminal would act on.
    if (page.error !== undefined) {
      return printable(
        `Page ${index + 1}: ${page.url}: no records. ${page.error}`,
      );
    }
    return `Page ${index + 1}: ${printable(page.url)}: ${page.found} ${page.found === 1 ? "record" : "records"}${dropped}`;
  });
  const model = findModel(scrapeModel);
  let inputTokens = 0;
  let outputTokens = 0;
  // Priced page by page, since each page is its own request.
  let cost = 0;
  for (const page of result.pages) {
    inputTokens += page.inputTokens;
    outputTokens += page.outputTokens;
    if (model !== undefined) cost += requestCost(model, page);
  }
  lines.push(
    `${result.items.length} ${result.items.length === 1 ? "record" : "records"} from ${result.pages.length} ${result.pages.length === 1 ? "page" : "pages"}, ${inputTokens.toLocaleString("en-US")} tokens in and ${outputTokens.toLocaleString("en-US")} out, ${model === undefined ? "cost unknown" : `$${cost.toFixed(4)}`} on ${scrapeModel}.`,
  );
  return lines.join("\n");
}
