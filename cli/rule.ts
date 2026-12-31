// Turns a sentence into a rule: a model writes it, a dry run shows what it
// would change, and a yes adds it to the file of the customer in CUSTOMER.
//
//   pnpm rule "<what the rule should do>" [--approve]
//
// --approve is a yes given in advance. The dry run reads DATABASE_URL's
// Postgres. Like pnpm scrape, it loads .env.local with Node's
// --env-file-if-exists and runs with the react-server condition.

import { createInterface } from "node:readline";

import type { Usage } from "../src/lib/models.ts";
import { canRun, modelFor } from "../src/lib/routing.ts";
import { withTrace } from "../src/lib/tracing.ts";
import { askYes } from "./commands.ts";
import { parseRuleArgs, proposeRule } from "./proposal.ts";
import { formatCost } from "./recording.ts";
import { printedError } from "./suppliers.ts";

const { stdin, stdout } = process;
/** Asks only a person who can see the dry run and type the answer. */
async function ask(question: string): Promise<boolean> {
  const input = createInterface({ input: stdin, output: stdout });
  try {
    return await askYes(question, input);
  } finally {
    input.close();
  }
}

const spent: Usage[] = [];
let code = 0;
try {
  const args = parseRuleArgs(process.argv.slice(2));
  if (!canRun("generate")) {
    throw new Error("Set ANTHROPIC_API_KEY in .env.local.");
  }
  await withTrace({ person: "terminal" }, () =>
    proposeRule(args, {
      model: modelFor("generate"),
      ask: stdin.isTTY && stdout.isTTY ? ask : null,
      spent,
    }),
  );
} catch (error) {
  console.error(printedError(error));
  code = 1;
}
if (spent.length > 0) console.error(formatCost(spent));
// The database connection stays open, which would keep Node running. A pipe
// on macOS takes writes asynchronously, so exit once they're out.
stdout.write("", () => process.exit(code));
