// Runs the shared research agent on one agent framework:
//
//   pnpm frameworks --only claude --topic vendor
//   pnpm frameworks --only langgraph --topic vendor [--thread <id>]
//
// With a Postgres DATABASE_URL, a LangGraph run that was killed continues from
// its last saved step when it's started again with its --thread. It loads
// .env.local with Node's --env-file-if-exists and runs with the react-server
// condition.

import { randomUUID } from "node:crypto";

import { config } from "../src/lib/config.ts";
import { agentModel } from "../src/lib/investigate.ts";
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
      model: agentModel(researchModel),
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
    researchOnOpenAI(questionOn(topic), agentModel(researchModel)),
};

let code = 0;
try {
  const { only, topic, thread } = parseFrameworksArgs(process.argv.slice(2));
  if (!config.anthropicApiKey) {
    throw new Error("Set ANTHROPIC_API_KEY in .env.local.");
  }
  const result = await withTrace({ tenant: "terminal" }, () =>
    runs[only](topic, thread),
  );
  console.log(printable(formatResult(result), { keepLines: true }));
  if (result.report === undefined) code = 1;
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
