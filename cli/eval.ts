// Scores WorkBot on the cases in content/eval, on the models it uses:
//
//   pnpm eval [--task chat|extract|triage|security|all] [--only <case id> | --smoke]
//     [--prompt workbot/system@2] [--runs 1-10]
//     [--gate] [--record] [--report <file>]
//
// The chat, the default, answers the golden set with a version of its prompt,
// before anyone gets it, and the judge task's model scores the answers.
// Security tries attacks on that version, and on how documents are read. The
// documents need the installed Google Chrome. Like pnpm extract, it loads
// .env.local with Node's --env-file-if-exists and runs with the react-server
// condition. Prompt versions come from DATABASE_URL's Postgres, where its
// calls are traced too. --gate fails a bad run, --record adds it to
// content/eval/scoreboard.jsonl and --report writes it as Markdown.

import { execFileSync } from "node:child_process";
import { appendFile, writeFile } from "node:fs/promises";

import {
  chatSuite,
  extractSuite,
  securitySuite,
  triageSuite,
  type Case,
} from "../src/lib/eval-suite.ts";
import { settings } from "../src/lib/customer.ts";
import { canRun, modelFor } from "../src/lib/routing.ts";
import type { Task } from "../src/lib/settings.ts";
import {
  readScoreboard,
  scoreboardFile,
  type EvalTask,
} from "../src/lib/scoreboard.ts";
import { spend, unsavedTraces, withTrace } from "../src/lib/tracing.ts";
import { printable } from "./commands.ts";
import { failures, report, warnings, type Result } from "./gate.ts";
import {
  findPrompt,
  parseEvalArgs,
  pickCases,
  runEval,
  usesPrompt,
} from "./golden.ts";
import { traceNames } from "./route-table.ts";

/** The tasks in the routing table that each eval calls. */
const calls: Record<EvalTask, Task[]> = {
  chat: ["chat", "judge"],
  extract: ["triage", "extract"],
  triage: ["triage"],
  security: ["chat", "judge", "triage", "extract"],
};

const person = "eval";

/** The commit being tested, ending in -dirty when tracked files, the scoreboard aside, have changed since. */
function commitNow(): string {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  const changed = git(
    ...["status", "--porcelain", "--untracked-files=no", "--"],
    ...[".", ":!content/eval/scoreboard.jsonl"],
  );
  return `${git("rev-parse", "--short=7", "HEAD")}${changed && "-dirty"}`;
}

const say = (line: string) => console.log(printable(line, { keepLines: true }));

let code = 0;
try {
  const {
    tasks,
    prompt: id,
    runs,
    only,
    ...asked
  } = parseEvalArgs(process.argv.slice(2));
  if (!canRun(...tasks.flatMap((task) => calls[task]))) {
    throw new Error(
      "Set ANTHROPIC_API_KEY in .env.local, and GEMINI_API_KEY when ROUTES sends one of these tasks to Google.",
    );
  }
  // Everything loads before the first call, so a mistake costs nothing.
  const measured = asked.gate || asked.record || asked.report !== undefined;
  const recorded = measured ? await readScoreboard() : [];
  const commit = measured ? commitNow() : "";
  const suites: { task: EvalTask; title: string; cases: Case[] }[] = [];
  for (const task of tasks) {
    const cases =
      task === "chat"
        ? await chatSuite(await findPrompt(id), modelFor("judge"))
        : task === "security"
          ? await securitySuite(await findPrompt(id), modelFor("judge"))
          : await { extract: extractSuite, triage: triageSuite }[task]();
    suites.push({
      task,
      title: usesPrompt(task) ? `${task} with ${id}` : task,
      cases: pickCases(cases, only),
    });
  }
  // Before the first call too: a path that can't be written would lose the run.
  if (asked.report !== undefined) await writeFile(asked.report, "");
  const results: Result[] = [];
  for (const [index, { task, title, cases }] of suites.entries()) {
    if (index > 0) console.log("");
    const since = new Date();
    const unsaved = unsavedTraces();
    const { hard, mean, sd } = await withTrace({ person }, () =>
      // A row quotes the model's words, so control characters print as escapes.
      runEval({ title, cases, runs, modelFor, print: say }),
    );
    if (!measured) continue;
    const { dollars, fallbacks, unpriced } = await spend({ person }, since);
    const { p95 } = await spend(
      {
        person,
        names:
          task === "security"
            ? Object.values(traceNames).flat()
            : traceNames[task],
      },
      since,
    );
    results.push({
      run: {
        at: since.toISOString(),
        commit,
        task,
        smoke: only === "smoke",
        cases: cases.length,
        runs,
        route: settings.routes[task === "security" ? "chat" : task][0],
        prompt: usesPrompt(task) ? id.replace(/^.*@/, "") : "code",
        judge: usesPrompt(task) ? settings.routes.judge[0] : null,
        mean,
        sd,
        hard: hard.reduce((sum, { times }) => sum + times, 0),
        dollars,
        p95,
      },
      hard,
      fallbacks,
      uncounted: unsavedTraces() - unsaved + unpriced,
    });
  }

  if (measured) {
    const written = report(results, recorded);
    if (asked.report !== undefined) await writeFile(asked.report, written);
    const failed = failures(results);
    console.log("");
    for (const line of warnings(results, recorded)) say(`Warning: ${line}`);
    for (const line of failed) say(`Failed: ${line}`);
    console.log(failed.length === 0 ? "PASS" : "FAIL");
    if (asked.gate && failed.length > 0) code = 1;
  }
  if (asked.record) {
    // Another model's answers would count for the route's, and a call that
    // wasn't counted may be one.
    const own = results.filter(
      ({ fallbacks, uncounted }) => fallbacks + uncounted === 0,
    );
    await appendFile(
      scoreboardFile(),
      own.map(({ run }) => `${JSON.stringify(run)}\n`).join(""),
    );
    console.log(`Recorded ${own.length} of ${results.length} tasks.`);
    if (own.length < results.length) code = 1;
  }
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
