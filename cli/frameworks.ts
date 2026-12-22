// Runs the shared research agent on every agent framework and topic, to
// compare them, or on one of each:
//
//   pnpm frameworks
//   pnpm frameworks --only claude --topic vendor
//   pnpm frameworks --only langgraph --topic vendor [--thread <id>]
//
// With a Postgres DATABASE_URL, a LangGraph run that was killed continues from
// its last saved step when it's started again with its --thread. It loads
// .env.local with Node's --env-file-if-exists and runs with the react-server
// condition.

import { randomUUID } from "node:crypto";

import { MemorySaver } from "@langchain/langgraph";

import { config } from "../src/lib/config.ts";
import { aiModel } from "../src/lib/routing.ts";
import {
  questionOn,
  researchModel,
  type ResearchResult,
  type ResearchTopic,
} from "../src/lib/research-agent.ts";
import { researchOnClaude } from "../src/lib/research-claude.ts";
import { researchOnLangGraph } from "../src/lib/research-langgraph.ts";
import { researchOnOpenAI } from "../src/lib/research-openai.ts";
import { withTrace } from "../src/lib/tracing.ts";
import { printable } from "./commands.ts";
import {
  allReported,
  compareFrameworks,
  endOf,
  formatComparison,
  formatResult,
  holdThread,
  openSaver,
  parseFrameworksArgs,
  type Framework,
} from "./framework-runs.ts";

async function onLangGraph(
  topic: ResearchTopic,
  given?: string,
): Promise<ResearchResult> {
  const { saver, kept } = await openSaver(config.databaseUrl, given);
  const thread = given ?? randomUUID();
  console.error(
    printable(
      `Thread ${thread}${kept ? "" : " (in memory: it can't be continued)"}`,
    ),
  );
  const run = () =>
    researchOnLangGraph({
      topic,
      thread,
      resume: given !== undefined,
      model: aiModel("anthropic", researchModel),
      saver,
    });
  try {
    return await (kept ? holdThread(config.databaseUrl!, thread, run) : run());
  } catch (error) {
    if (kept && given === undefined) {
      console.error(
        `To continue: pnpm frameworks --only langgraph --topic ${topic} --thread ${thread}`,
      );
    }
    throw error;
  }
}

const runs: Record<
  Framework,
  (topic: ResearchTopic, thread?: string) => Promise<ResearchResult>
> = {
  langgraph: onLangGraph,
  claude: (topic) => researchOnClaude(questionOn(topic)),
  openai: (topic) =>
    researchOnOpenAI(questionOn(topic), aiModel("anthropic", researchModel)),
};

const reportsFolder = ".data/frameworks";

/** Compares them all, and says whether every run wrote a report. */
async function compareAll(): Promise<boolean> {
  const outcomes = await compareFrameworks(
    {
      ...runs,
      // In memory: the others save nothing, so saving would only slow it.
      langgraph: (topic) =>
        researchOnLangGraph({
          topic,
          thread: randomUUID(),
          resume: false,
          model: aiModel("anthropic", researchModel),
          saver: new MemorySaver(),
        }),
    },
    reportsFolder,
    (outcome) =>
      console.error(
        printable(`${outcome.topic}, ${outcome.framework}: ${endOf(outcome)}`),
      ),
  );
  console.log(`\n${formatComparison(outcomes)}`);
  console.log(`\nThe reports are in ${reportsFolder}/.`);
  return allReported(outcomes);
}

let code = 0;
try {
  const args = parseFrameworksArgs(process.argv.slice(2));
  if (!config.anthropicApiKey) {
    throw new Error("Set ANTHROPIC_API_KEY in .env.local.");
  }
  const reported = await withTrace({ tenant: "terminal" }, async () => {
    if (args === undefined) return compareAll();
    const result = await runs[args.only](args.topic, args.thread);
    console.log(printable(formatResult(result), { keepLines: true }));
    return result.report !== undefined;
  });
  if (!reported) code = 1;
} catch (error) {
  console.error(
    printable(error instanceof Error ? error.message : String(error), {
      keepLines: true,
    }),
  );
  code = 1;
}
// The database connections stay open, which would keep Node running. A pipe
// on macOS takes writes asynchronously, so exit once they're out.
process.stdout.write("", () => process.exit(code));
