// Scrapes suppliers from a web page: each record, its values as the page
// writes them, prints as JSON on stdout, and what each page gave, with the
// run's tokens and dollars, on stderr.
//
//   pnpm scrape <url> [--pages n]
//
// Like pnpm chat, it loads .env.local with Node's --env-file-if-exists and
// runs with the react-server condition, so src/lib/config.ts's `server-only`
// import loads its empty build. It reads pages on the read
// task's model, and follows each page's next link up to n pages.

import { modelFor } from "../src/lib/routing.ts";
import { scrape } from "../src/lib/scrape.ts";
import { withTrace } from "../src/lib/tracing.ts";
import {
  formatRecords,
  formatReport,
  parseScrapeArgs,
  printedError,
  Supplier,
} from "./suppliers.ts";

let args;
try {
  args = parseScrapeArgs(process.argv.slice(2));
} catch (error) {
  console.error(printedError(error));
  process.exit(1);
}
const model = modelFor("read");
try {
  const result = await withTrace({ tenant: "terminal" }, () =>
    scrape(args.url, Supplier, model, {
      pages: args.pages,
    }),
  );
  console.error(formatReport(result, model.modelId));
  // A pipe on macOS takes writes asynchronously, so exit only once the
  // records are all written, or `> suppliers.json` could get half of them.
  process.stdout.write(`${formatRecords(result)}\n`, () => process.exit(0));
} catch (error) {
  console.error(`The scrape stopped: ${printedError(error)}`);
  process.exit(1);
}
