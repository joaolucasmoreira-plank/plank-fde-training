// Extracts a typed record from a document: the record, each field's
// confidence and the fields to check, then the run's tokens and dollars.
//
//   pnpm extract <file or url> --as invoice|email|letter|job
//
// Like pnpm video, it loads .env.local with Node's --env-file-if-exists and
// runs with the react-server condition, so src/lib/config.ts's `server-only`
// import loads its empty build. It reads on claude-haiku-5-5 with
// ANTHROPIC_API_KEY.

import { schemas } from "../src/lib/document-model.ts";
import { extract, type Usage } from "../src/lib/extract.ts";
import { agentModel } from "../src/lib/investigate.ts";
import { printable } from "./commands.ts";
import {
  extractModel,
  formatExtraction,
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
try {
  const source = await sourceFor(args.target);
  const result = await extract(
    source,
    schemas[args.kind],
    agentModel(extractModel),
    { spent },
  );
  // The record quotes the document, so control characters print as
  // escapes, never reaching the terminal.
  console.log(
    printable(formatExtraction(args.kind, result), { keepLines: true }),
  );
  console.error(`\n${formatCost(spent, extractModel)}`);
} catch (error) {
  console.error(
    printable(`Couldn't extract from ${args.target}: ${message(error)}`, {
      keepLines: true,
    }),
  );
  if (spent.length > 0) console.error(formatCost(spent, extractModel));
  process.exit(1);
}
