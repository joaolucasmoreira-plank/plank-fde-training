// Extracts a typed record from a document: the record, each field's
// confidence and the fields to check, then the run's tokens and dollars.
//
//   pnpm extract <file or url> [--as invoice|email|letter|job]
//
// Without --as, the model tells the kind first, in one more call, and a
// document that fits none of the kinds, or too little, stops there.
//
// Like pnpm video, it loads .env.local with Node's --env-file-if-exists and
// runs with the react-server condition, so src/lib/config.ts's `server-only`
// import loads its empty build. It reads on claude-haiku-5-5 with
// ANTHROPIC_API_KEY.

import { schemas } from "../src/lib/document-model.ts";
import {
  classify,
  content,
  extract,
  fittingKind,
  UnfitDocumentError,
  type Source,
  type Usage,
} from "../src/lib/extract.ts";
import { agentModel } from "../src/lib/investigate.ts";
import { withTrace } from "../src/lib/tracing.ts";
import { printable } from "./commands.ts";
import {
  extractModel,
  formatExtraction,
  formatUnfit,
  parseExtractArgs,
  sourceFor,
} from "./extraction.ts";
import { formatCost } from "./recording.ts";

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

let args;
try {
  args = parseExtractArgs(process.argv.slice(2));
} catch (error) {
  console.error(message(error));
  process.exit(1);
}

// Each model call joins as it answers, so a run that fails still says what
// it spent.
const spent: Usage[] = [];
const terminal = { tenant: "terminal" };
try {
  const source = await sourceFor(args.target);
  const model = agentModel(extractModel);
  // A page is fetched once, as text, so telling its kind and reading it
  // see the same document.
  let document: Source = source;
  if (source.kind === "url") {
    const [page] = await content(source);
    if (page.type === "text") document = { kind: "text", text: page.text };
  }
  const kind =
    args.kind ??
    fittingKind(
      await withTrace(terminal, () => classify(document, model, { spent })),
    );
  const result = await withTrace(terminal, () =>
    extract(document, schemas[kind], model, { spent }),
  );
  // The record quotes the document, so control characters print as
  // escapes, never reaching the terminal.
  console.log(
    printable(formatExtraction(kind, result, args.kind === undefined), {
      keepLines: true,
    }),
  );
  console.error(`\n${formatCost(spent, extractModel)}`);
} catch (error) {
  if (error instanceof UnfitDocumentError) {
    console.log(formatUnfit(error.classification));
    console.error(`\n${formatCost(spent, extractModel)}`);
    process.exit(1);
  }
  console.error(
    printable(`Couldn't extract from ${args.target}: ${message(error)}`, {
      keepLines: true,
    }),
  );
  if (spent.length > 0) console.error(formatCost(spent, extractModel));
  process.exit(1);
}
// The traces leave a database connection open, which would keep Node
// running. A pipe on macOS takes writes asynchronously, so exit once they're out.
process.stdout.write("", () => process.exit(0));
