// Scores WorkBot on the cases in content/eval, on the models it uses:
//
//   pnpm eval [--task chat|extract|triage|all] [--only <case id> | --smoke]
//     [--prompt workbot/system@2] [--runs 1-10]
//
// The chat, the default, answers the golden set with a version of its prompt,
// before anyone gets it, and the judge task's model scores the answers. The
// documents need the installed Google Chrome. Like pnpm extract, it loads
// .env.local with Node's --env-file-if-exists and runs with the react-server
// condition. Prompt versions come from DATABASE_URL's Postgres, where its
// calls are traced too.

import {
  chatSuite,
  extractSuite,
  triageSuite,
  type Case,
  type EvalTask,
} from "../src/lib/eval-suite.ts";
import { canRun, modelFor, type Task } from "../src/lib/routing.ts";
import { withTrace } from "../src/lib/tracing.ts";
import { printable } from "./commands.ts";
import { findPrompt, parseEvalArgs, pickCases, runEval } from "./golden.ts";

/** The tasks in the routing table that each eval calls. */
const calls: Record<EvalTask, Task[]> = {
  chat: ["chat", "judge"],
  extract: ["triage", "extract"],
  triage: ["triage"],
};

let code = 0;
try {
  const {
    tasks,
    prompt: id,
    runs,
    only,
  } = parseEvalArgs(process.argv.slice(2));
  if (!canRun(...tasks.flatMap((task) => calls[task]))) {
    throw new Error(
      "Set ANTHROPIC_API_KEY in .env.local, and GEMINI_API_KEY when ROUTES sends one of these tasks to Google.",
    );
  }
  // Every task's cases load before the first call, so a mistake costs nothing.
  const suites: { title: string; cases: Case[] }[] = [];
  for (const task of tasks) {
    const cases =
      task === "chat"
        ? await chatSuite(await findPrompt(id), modelFor("judge"))
        : await { extract: extractSuite, triage: triageSuite }[task]();
    suites.push({
      title: task === "chat" ? `chat with ${id}` : task,
      cases: pickCases(cases, only),
    });
  }
  await withTrace({ tenant: "eval" }, async () => {
    for (const [index, suite] of suites.entries()) {
      if (index > 0) console.log("");
      await runEval({
        ...suite,
        runs,
        modelFor,
        // A row quotes the model's words, so control characters print as escapes.
        print: (line) => console.log(printable(line, { keepLines: true })),
      });
    }
  });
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
