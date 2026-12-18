// Scrapes suppliers from a web page: each record, its values as the page
// writes them, prints as JSON on stdout, and what each page gave, with the
// run's tokens and dollars, on stderr.
//
//   pnpm scrape <url> [--pages n]
//
// Like pnpm chat, it loads .env.local with Node's --env-file-if-exists and
// runs with the react-server condition, so src/lib/config.ts's `server-only`
// import loads its empty build. It reads pages on claude-haiku-5-5 with
// ANTHROPIC_API_KEY, and follows each page's next link up to n pages.

import { agentModel } from "../src/lib/investigate.ts";
import { scrape } from "../src/lib/scrape.ts";
import { withTrace } from "../src/lib/tracing.ts";
import {
  formatRecords,
  formatReport,
  parseScrapeArgs,
  scrapeModel,
  Supplier,
} from "./suppliers.ts";

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

let args;
try {
  args = parseScrapeArgs(process.argv.slice(2));
} catch (error) {
  console.error(message(error));
  process.exit(1);
}
try {
  const result = await withTrace({ tenant: "terminal" }, () =>
    scrape(args.url, Supplier, agentModel(scrapeModel), {
      pages: args.pages,
    }),
  );
  console.error(formatReport(result));
  // A pipe on macOS takes writes asynchronously, so exit only once the
  // records are all written, or `> suppliers.json` could get half of them.
  process.stdout.write(`${formatRecords(result)}\n`, () => process.exit(0));
} catch (error) {
  console.error(`The scrape stopped: ${message(error)}`);
  process.exit(1);
}
