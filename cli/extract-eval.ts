// Scores the extraction engine on the 21 labeled documents in
// content/eval/documents: for each, Chrome renders the HTML, an invoice as
// an A4 PDF and anything else as a full-page screenshot; the model tells
// its kind, then reads it with the expected kind's schema, and a Markdown
// row says which checked fields came back wrong. The 3 documents labeled
// none are only told, and score when WorkBot refuses them. The total and
// the run's tokens and dollars come last.
//
//   pnpm extract:eval
//
// It runs the installed Google Chrome through playwright-core and reads on
// claude-haiku-5-5 with ANTHROPIC_API_KEY, 2 calls a document and 1 for
// one labeled none. Like pnpm extract, it loads .env.local with Node's
// --env-file-if-exists and runs with the react-server condition.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { chromium } from "playwright-core";

import type { Kind } from "../src/lib/document-model.ts";
import type { Source, Usage } from "../src/lib/extract.ts";
import { agentModel } from "../src/lib/investigate.ts";
import { withTrace } from "../src/lib/tracing.ts";
import { printable } from "./commands.ts";
import { parseExpected, runEval } from "./extraction-eval.ts";
import { extractModel } from "./extraction.ts";
import { formatCost } from "./recording.ts";

const folder = path.join(import.meta.dirname, "../content/eval/documents");

const spent: Usage[] = [];
let code = 0;
const chrome = await chromium.launch({ channel: "chrome", headless: true });
try {
  const documents = (await readdir(folder))
    .filter((file) => file.endsWith(".html"))
    .map((file) => file.slice(0, -".html".length))
    .sort();
  const labels = parseExpected(
    JSON.parse(await readFile(path.join(folder, "expected.json"), "utf8")),
    documents,
  );

  const render = async (name: string, kind: Kind | "none"): Promise<Source> => {
    const page = await chrome.newPage({
      viewport: { width: 900, height: 1200 },
    });
    try {
      // The documents are this repo's own and load nothing, so the page is
      // set from the file rather than navigated to.
      await page.setContent(
        await readFile(path.join(folder, `${name}.html`), "utf8"),
      );
      return kind === "invoice"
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
    } finally {
      await page.close();
    }
  };

  await withTrace({ tenant: "terminal" }, () =>
    runEval({
      labels,
      render,
      model: agentModel(extractModel),
      spent,
      // A row quotes the model's words, so control characters print as escapes.
      print: (line) => console.log(printable(line)),
    }),
  );
  console.error(`\n${formatCost(spent, extractModel)}`);
} catch (error) {
  console.error(
    printable(error instanceof Error ? error.message : String(error), {
      keepLines: true,
    }),
  );
  if (spent.length > 0) console.error(formatCost(spent, extractModel));
  code = 1;
} finally {
  await chrome.close();
}
// The traces leave a database connection open, which would keep Node
// running. A pipe on macOS takes writes asynchronously, so exit once they're out.
process.stdout.write("", () => process.exit(code));
