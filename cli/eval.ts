// Scores a version of the chat's prompt on the golden set in
// content/eval/golden.json, before anyone gets it:
//
//   pnpm eval [--prompt workbot/system@2] [--runs 1-10] [--only refusal]
//
// Answers run on the chat task's model and scores on the judge
// task's. Like pnpm extract, it loads .env.local with Node's
// --env-file-if-exists and runs with the react-server condition. Versions
// come from DATABASE_URL's Postgres, where its calls are traced too.

import { readFile } from "node:fs/promises";
import path from "node:path";

import { parseGolden } from "../src/lib/eval.ts";
import { canRun, modelFor } from "../src/lib/routing.ts";
import { withTrace } from "../src/lib/tracing.ts";
import { printable } from "./commands.ts";
import { findPrompt, parseEvalArgs, runEval } from "./golden.ts";

const file = path.join(import.meta.dirname, "../content/eval/golden.json");

let code = 0;
try {
  const { prompt: id, runs, only } = parseEvalArgs(process.argv.slice(2));
  const cases = parseGolden(JSON.parse(await readFile(file, "utf8"))).filter(
    ({ kind }) => only === undefined || kind === only,
  );
  if (!canRun("chat", "judge")) {
    throw new Error(
      "Set ANTHROPIC_API_KEY in .env.local, and OPENAI_API_KEY when ROUTES sends chat or judge to OpenAI.",
    );
  }
  const prompt = await findPrompt(id);
  await withTrace({ tenant: "eval" }, () =>
    runEval({
      cases,
      prompt,
      runs,
      model: modelFor("chat"),
      judgeModel: modelFor("judge"),
      // A row quotes the model's words, so control characters print as escapes.
      print: (line) => console.log(printable(line, { keepLines: true })),
    }),
  );
} catch (error) {
  console.error(
    printable(error instanceof Error ? error.message : String(error), {
      keepLines: true,
    }),
  );
  code = 1;
}
// The database connection stays open, which would keep Node running. A pipe
// on macOS takes writes asynchronously, so exit once they're out.
process.stdout.write("", () => process.exit(code));
