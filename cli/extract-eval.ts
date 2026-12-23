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
// the triage and extract tasks' models, 2 calls a document and 1 for
// one labeled none. Like pnpm extract, it loads .env.local with Node's
// --env-file-if-exists and runs with the react-server condition.

import { loadDocuments } from "../src/lib/eval-documents.ts";
import type { Usage } from "../src/lib/models.ts";
import { modelFor } from "../src/lib/routing.ts";
import { withTrace } from "../src/lib/tracing.ts";
import { printable } from "./commands.ts";
import { runEval } from "./extraction-eval.ts";
import { formatCost } from "./recording.ts";

const spent: Usage[] = [];
let code = 0;
try {
  const documents = await loadDocuments();
  await withTrace({ tenant: "terminal" }, () =>
    runEval({
      ...documents,
      models: { triage: modelFor("triage"), extract: modelFor("extract") },
      spent,
      // A row quotes the model's words, so control characters print as escapes.
      print: (line) => console.log(printable(line)),
    }),
  );
  console.error(`\n${formatCost(spent)}`);
} catch (error) {
  console.error(
    printable(error instanceof Error ? error.message : String(error), {
      keepLines: true,
    }),
  );
  if (spent.length > 0) console.error(formatCost(spent));
  code = 1;
}
// The traces leave a database connection open, which would keep Node
// running. A pipe on macOS takes writes asynchronously, so exit once they're out.
process.stdout.write("", () => process.exit(code));
