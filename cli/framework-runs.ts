// How `pnpm frameworks` reads its arguments, chooses where runs are saved and
// prints a result. Plain functions, so tests call them without a model.

import { MemorySaver, type BaseCheckpointSaver } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import postgres, { type TransactionSql } from "postgres";

import {
  maxModelCalls,
  researchQuestions,
  type ResearchResult,
  type ResearchTopic,
} from "../src/lib/research-agent.ts";

/** The frameworks that run the shared research agent. */
export const frameworks = ["langgraph", "claude", "openai"] as const;
export type Framework = (typeof frameworks)[number];

const topics = researchQuestions.map(({ topic }) => topic);

export const frameworksUsage = `Usage: pnpm frameworks --only <framework> --topic <topic> [--thread <id>, langgraph only]
Frameworks: ${frameworks.join(", ")}
Topics: ${topics.join(", ")}`;

export type FrameworksArgs = {
  only: Framework;
  topic: ResearchTopic;
  /** The saved run to continue. */
  thread?: string;
};

/** Reads the flags, or throws a message that ends with the usage. */
export function parseFrameworksArgs(argv: string[]): FrameworksArgs {
  const fail = (message: string): never => {
    throw new Error(`${message}\n${frameworksUsage}`);
  };
  const given: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const [, name, inline] = /^--(only|topic|thread)(?:=(.*))?$/.exec(
      argv[i],
    ) ?? [undefined, undefined, undefined];
    if (name === undefined) return fail(`Unknown argument ${argv[i]}.`);
    const value = inline ?? argv[++i];
    if (!value || value.startsWith("--")) fail(`--${name} takes a value.`);
    if (name in given) fail(`Give --${name} once.`);
    given[name] = value;
  }
  const only = frameworks.find((name) => name === given.only);
  if (only === undefined) {
    return fail(
      given.only === undefined
        ? "Say which framework to run with --only."
        : `There is no framework "${given.only}".`,
    );
  }
  const topic = topics.find((name) => name === given.topic);
  if (topic === undefined) {
    return fail(
      given.topic === undefined
        ? "Say what to research with --topic."
        : `There is no topic "${given.topic}".`,
    );
  }
  if (given.thread !== undefined && only !== "langgraph") {
    return fail(
      `--thread is for langgraph only: a run on ${only} isn't saved, so it can't be continued.`,
    );
  }
  return { only, topic, thread: given.thread };
}

/** The Postgres schema LangGraph keeps its own tables in, apart from the app's. */
export const runsSchema = "langgraph";

/**
 * Where runs are saved: in Postgres when `databaseUrl` is a Postgres address,
 * and otherwise in memory, which ends with the program, so `thread` can't be
 * continued there.
 */
export async function openSaver(
  databaseUrl: string | undefined,
  thread?: string,
): Promise<{ saver: BaseCheckpointSaver; kept: boolean }> {
  if (!databaseUrl || !/^postgres(ql)?:\/\//.test(databaseUrl)) {
    if (thread !== undefined) {
      throw new Error(
        "--thread needs Postgres: without a postgres:// DATABASE_URL in .env.local, runs are kept in memory and end with the program.",
      );
    }
    return { saver: new MemorySaver(), kept: false };
  }
  const saver = PostgresSaver.fromConnString(databaseUrl, {
    schema: runsSchema,
  });
  // Two first runs at once would both create the tables, and one would fail.
  await inTransaction(databaseUrl, async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${runsSchema}, 0))`;
    await saver.setup();
  });
  return { saver, kept: true };
}

/**
 * Runs `run` in a transaction on a connection of its own, for the lock it
 * takes there. Postgres drops the lock when the process ends, even when it's
 * killed. It belongs to the transaction, not the session, so it also holds
 * through a connection pooler such as Neon's.
 */
async function inTransaction<T>(
  databaseUrl: string,
  run: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const { result } = await sql.begin(async (tx) => ({
      result: await run(tx),
    }));
    return result;
  } finally {
    await sql.end();
  }
}

/**
 * Runs `run` while holding a lock on the thread, or throws when another
 * process holds it, so 2 never continue one run and pay for its calls twice.
 */
export function holdThread<T>(
  databaseUrl: string,
  thread: string,
  run: () => Promise<T>,
): Promise<T> {
  return inTransaction(databaseUrl, async (tx) => {
    // The transaction sits idle for the whole run, which some servers end.
    await tx`set local idle_in_transaction_session_timeout = 0`;
    const [{ held }] = await tx`
      select pg_try_advisory_xact_lock(
        hashtextextended(${`${runsSchema}:${thread}`}, 0)
      ) as held`;
    if (held !== true) {
      throw new Error(
        `The run "${thread}" is already going in another terminal. Wait for it to end, or stop it first.`,
      );
    }
    return run();
  });
}

function whyNoReport({ findings, usage }: ResearchResult): string {
  if (usage.modelCalls >= maxModelCalls) {
    return `it reached the limit of ${maxModelCalls} model calls`;
  }
  return findings.length === 0
    ? "it saved no finding to base one on"
    : "the model didn't write one from its findings";
}

/** A result as printed: the report, its sources, the findings and what it took. */
export function formatResult(result: ResearchResult): string {
  const { report, findings, toolCalls, usage, dollars, milliseconds } = result;
  const number = (value: number) => value.toLocaleString("en-US");
  const sources = [...new Set(findings.map(({ source }) => source))];
  const failed = toolCalls.filter((call) => call.failed).length;
  return [
    report ?? `The run ended without a report: ${whyNoReport(result)}.`,
    ...(sources.length > 0
      ? [
          ["Sources:", ...sources.map((source) => `- ${source}`)].join("\n"),
          [
            "Findings:",
            ...findings.map(({ claim, source }) => `- ${claim} [${source}]`),
          ].join("\n"),
        ]
      : []),
    [
      `${usage.modelCalls} model calls, ${toolCalls.length} tool calls (${failed} failed)`,
      `${number(usage.inputTokens)} input tokens (${number(usage.cacheReadTokens)} from the cache), ${number(usage.outputTokens)} output tokens`,
      `$${dollars.toFixed(4)}, ${(milliseconds / 1000).toFixed(1)} seconds`,
    ].join("\n"),
  ].join("\n\n");
}
