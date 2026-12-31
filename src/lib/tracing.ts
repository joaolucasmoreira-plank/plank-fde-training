import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { wrapLanguageModel } from "ai";
import { z } from "zod";

import { query, reasonOf } from "./db.ts";
import { findModel, requestCost } from "./models.ts";
import { traceError } from "./redact.ts";

// Every model call, kept in the `traces` table: whose it was, what it was
// for, its tokens, dollars and milliseconds, and whether it failed. Never
// what was asked or answered. cli/ runs this file in Node, outside Next.js,
// so it imports relative paths only.

/** Who a call is charged to, what it does, and the version of its prompt. */
export type TraceContext = {
  /** An account's email, a service's `service:` and name, or a program's name, such as `workflow` or `terminal`. */
  person: string;
  name: string;
  /** Such as `workbot/intake@1`. Bump the number when the prompt changes. */
  prompt: string;
};

const unknown: TraceContext = {
  person: "unknown",
  name: "unknown",
  prompt: "unknown",
};

type RunContext = TraceContext & {
  /**
   * Keeps the server running until a call's trace is saved. A route whose
   * requests can be cancelled passes Next.js's `after`, since Vercel may
   * otherwise stop it as soon as the person does.
   */
  keepAlive?: (saved: Promise<void>) => void;
  /** Whether the call is made because the model before it was down. */
  fallback?: boolean;
};

const contexts = new AsyncLocalStorage<RunContext>();

/**
 * Runs `fn` with its model calls charged and labeled. What's left out comes
 * from the withTrace around this one, so a route names the person once and
 * each function names its own prompt.
 */
export function withTrace<T>(context: Partial<RunContext>, fn: () => T): T {
  const around = contexts.getStore() ?? unknown;
  return contexts.run({ ...around, ...context }, fn);
}

/** The tokens of one call: `input` is the whole prompt, with the cached part in it. */
type Tokens = {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
};

/** How a call ended: well, when it has neither an error nor `stopped`. */
type Outcome = {
  /** Left out when the API didn't count them. */
  tokens?: Tokens;
  error?: unknown;
  /** Whether the person stopped it, which isn't a failure. */
  stopped?: boolean;
};

type Trace = TraceContext &
  Outcome & {
    model: string;
    /** Null when nothing timed the call. */
    ms: number | null;
    /** What it cost, when already known. Worked out from the tokens otherwise. */
    dollars?: number;
    fallback?: boolean;
  };

/** How long a call waits for its trace to be saved. */
export const saveTimeoutMs = 2_000;

let unsaved = 0;
/** How many traces this process couldn't save, so a sum of them can be told incomplete. */
export const unsavedTraces = () => unsaved;

// Why a call failed, without what was said: these errors quote the reply.
// Others can quote what was sent, so personal data in them becomes labels.
function errorText(error: unknown): string {
  const quotes =
    error instanceof Error && /JSONParse|TypeValidation/.test(error.name);
  return traceError(quotes ? error.name : reasonOf(error));
}

/**
 * Saves one call. Never throws, and gives up after `timeoutMs`: a trace that
 * can't be saved is logged, and the reply still goes out.
 */
export async function recordTrace(
  trace: Trace,
  timeoutMs = saveTimeoutMs,
): Promise<void> {
  const { tokens, error, stopped = false } = trace;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const model = findModel(trace.model);
    const dollars =
      trace.dollars ??
      (tokens && model
        ? requestCost(model, {
            inputTokens: tokens.input,
            outputTokens: tokens.output,
            cacheReadTokens: tokens.cacheRead,
            cacheWriteTokens: tokens.cacheWrite,
          })
        : null);
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer within ${timeoutMs} ms`)),
        timeoutMs,
      );
    });
    await Promise.race([
      query(
        `insert into traces (person, name, prompt, model, input, output,
           cached, dollars, ms, ok, stopped, error, fallback, redacted)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true)`,
        [
          trace.person,
          trace.name,
          trace.prompt,
          trace.model,
          tokens?.input ?? null,
          tokens?.output ?? null,
          tokens ? (tokens.cacheRead ?? 0) : null,
          dollars,
          trace.ms,
          error === undefined,
          stopped,
          error === undefined ? null : errorText(error),
          trace.fallback ?? false,
        ],
      ),
      late,
    ]);
  } catch (failure) {
    unsaved++;
    console.error("A model call's trace wasn't saved:", reasonOf(failure));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Starts timing a call to `model`, and returns what saves it once it ends.
 * The context is read now: a stream can end after its request's is gone.
 */
export function startTrace(model: string): (outcome: Outcome) => Promise<void> {
  const { keepAlive, ...context }: RunContext = contexts.getStore() ?? unknown;
  const saved = Promise.withResolvers<void>();
  keepAlive?.(saved.promise);
  const start = performance.now();
  return async (outcome) => {
    await recordTrace({
      ...context,
      model,
      ms: Math.round(performance.now() - start),
      ...outcome,
    });
    saved.resolve();
  };
}

/**
 * How a call that threw, or whose stream was dropped, ended. A caller's
 * timeout is a failure; any other abort is someone stopping it.
 */
function brokenOff(error: unknown, signal: AbortSignal | undefined): Outcome {
  if (!signal?.aborted) return { error: error ?? new Error("no reason given") };
  const reason: unknown = signal.reason;
  return reason instanceof Error && reason.name === "TimeoutError"
    ? { error: reason }
    : { stopped: true };
}

type Wrapped = ReturnType<typeof wrapLanguageModel>;
type Usage = Awaited<ReturnType<Wrapped["doGenerate"]>>["usage"];

function tokensOf({ inputTokens, outputTokens }: Usage): Tokens | undefined {
  // With neither counted, the call's tokens are unknown, not 0.
  if (inputTokens.total === undefined && outputTokens.total === undefined) {
    return undefined;
  }
  return {
    input: inputTokens.total ?? 0,
    output: outputTokens.total ?? 0,
    cacheRead: inputTokens.cacheRead,
    cacheWrite: inputTokens.cacheWrite,
  };
}

/** `model`, with each of its calls saved as a trace, a retried call once per try. */
export function traced(
  model: Parameters<typeof wrapLanguageModel>[0]["model"],
): Wrapped {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: async ({ doGenerate, params, model: { modelId } }) => {
        const end = startTrace(modelId);
        try {
          const result = await doGenerate();
          await end({ tokens: tokensOf(result.usage) });
          return result;
        } catch (error) {
          await end(brokenOff(error, params.abortSignal));
          throw error;
        }
      },
      wrapStream: async ({ doStream, params, model: { modelId } }) => {
        const end = startTrace(modelId);
        try {
          const result = await doStream();
          return {
            ...result,
            stream: watch(result.stream, end, params.abortSignal),
          };
        } catch (error) {
          await end(brokenOff(error, params.abortSignal));
          throw error;
        }
      },
    },
  });
}

type Parts = Awaited<ReturnType<Wrapped["doStream"]>>["stream"];

// Passes a stream through and saves its trace when it ends, before the
// reader hears of it: a server may be frozen once its response is done.
function watch(
  stream: Parts,
  end: (outcome: Outcome) => Promise<void>,
  signal: AbortSignal | undefined,
): Parts {
  const reader = stream.getReader();
  const outcome: Outcome = {};
  let finished = false;
  let saving: Promise<void> | undefined;
  // Once only: a reader can cancel while the last read is on its way.
  const save = (last: Outcome) => (saving ??= end({ ...outcome, ...last }));

  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          // A stream that just ends, with no finish, was cut off.
          const cutOff = new Error("The reply ended before it finished");
          await save(
            finished || outcome.error ? {} : brokenOff(cutOff, signal),
          );
          controller.close();
          return;
        }
        if (value.type === "finish") {
          finished = true;
          outcome.tokens = tokensOf(value.usage);
        }
        if (value.type === "error") {
          Object.assign(outcome, brokenOff(value.error, signal));
        }
        controller.enqueue(value);
      } catch (error) {
        await save(brokenOff(error, signal));
        controller.error(error);
      }
    },
    async cancel(reason) {
      // Without an abort, a reader that walks away is a stop too, unless the
      // reply had already finished or failed.
      const last = signal?.aborted
        ? brokenOff(reason, signal)
        : { stopped: true };
      await Promise.all([
        save(finished || outcome.error ? {} : last),
        reader.cancel(reason),
      ]);
    },
  });
}

const Spend = z.object({ calls: z.number(), dollars: z.number() });

const TraceSummary = z.object({
  calls: z.number(),
  errors: z.number(),
  dollars: z.number(),
  /** Tokens read from the cache. */
  cached: z.number(),
  /** The median and 95th percentile time of the calls that worked. Null without any. */
  p50: z.number().nullable(),
  p95: z.number().nullable(),
  /** Each person's and prompt version's share, the costliest first. */
  people: z.array(Spend.extend({ person: z.string() })),
  prompts: z.array(
    Spend.extend({ prompt: z.string(), p50: z.number().nullable() }),
  ),
  /** The newest calls, newest first. */
  latest: z.array(
    z.object({
      id: z.string(),
      /** An ISO string in UTC. */
      createdAt: z.string(),
      person: z.string(),
      name: z.string(),
      model: z.string(),
      input: z.number().nullable(),
      output: z.number().nullable(),
      cached: z.number().nullable(),
      dollars: z.number().nullable(),
      ms: z.number().nullable(),
      ok: z.boolean(),
      stopped: z.boolean(),
      error: z.string().nullable(),
    }),
  ),
});
export type TraceSummary = z.infer<typeof TraceSummary>;

/** How many of the newest calls a summary lists. */
export const latestCount = 20;

// A stopped call took as long as the person let it, so it isn't timed.
const percentile = (share: number) =>
  `percentile_cont(${share}) within group (order by ms)
     filter (where ok and not stopped)`;

const spendColumns = `count(*)::int as calls,
  coalesce(sum(dollars), 0)::float8 as dollars`;

// A stopped call is `ok`, so it counts as a call and never as a failure.
const failed = "not ok";

/** What the model calls of the last `hours` cost, how long they took and how many failed. */
export async function traceSummary(hours: number): Promise<TraceSummary> {
  const recent = `from traces
    where created_at > now() - make_interval(hours => $1::int)`;
  const [[totals], people, prompts, latest] = await Promise.all([
    query(
      `select ${spendColumns}, (count(*) filter (where ${failed}))::int as errors,
         coalesce(sum(cached), 0)::float8 as cached,
         ${percentile(0.5)} as p50, ${percentile(0.95)} as p95
       ${recent}`,
      [hours],
    ),
    query(
      `select person, ${spendColumns} ${recent}
       group by person order by dollars desc, calls desc, person`,
      [hours],
    ),
    query(
      `select prompt, ${spendColumns}, ${percentile(0.5)} as p50 ${recent}
       group by prompt order by dollars desc, calls desc, prompt`,
      [hours],
    ),
    query(
      `select id, person, name, model, input, output, cached, dollars, ms,
         ok, stopped, error,
         to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           as "createdAt"
       ${recent}
       order by created_at desc, seq desc limit ${latestCount}`,
      [hours],
    ),
  ]);
  return TraceSummary.parse({ ...totals, people, prompts, latest });
}

/** Each model's calls and failures in the last `hours`, and the calls it answered for one that was down. */
export async function modelHealth(hours: number) {
  const rows = await query(
    `select model, count(*)::int as calls,
       (count(*) filter (where ${failed}))::int as failed,
       (count(*) filter (where fallback and ok and not stopped))::int
         as "stoodIn"
     from traces
     where created_at > now() - make_interval(hours => $1::int)
     group by model order by calls desc, model`,
    [hours],
  );
  return z
    .array(
      z.object({
        model: z.string(),
        calls: z.number(),
        failed: z.number(),
        stoodIn: z.number(),
      }),
    )
    .parse(rows);
}

/**
 * What a person's calls cost since a moment, and the 95th percentile time of
 * those that worked: all of them, or only one model's or those with any of
 * these names. `unpriced` counts the ones that worked with no price saved,
 * which `dollars` leaves out, and `fallbacks` the ones a model answered for
 * another that was down.
 */
export async function spend(
  {
    person,
    names,
    model,
  }: { person: string; names?: string[]; model?: string },
  since: Date,
) {
  const [row] = await query(
    `select ${spendColumns}, ${percentile(0.95)} as p95,
       (count(*) filter (where ok and not stopped and dollars is null))::int
         as unpriced,
       (count(*) filter (where fallback and ok and not stopped))::int
         as fallbacks
     from traces
     where person = $1 and ($2::text[] is null or name = any($2::text[]))
       and ($3::text is null or model = $3)
       and created_at >= $4::timestamptz`,
    [person, names ?? null, model ?? null, since.toISOString()],
  );
  return Spend.extend({
    p95: z.number().nullable(),
    unpriced: z.number(),
    fallbacks: z.number(),
  }).parse(row);
}

/** What the hourly watch compares: the last hour's calls and failures, and the last 24 hours' dollars. */
export async function traceTotals() {
  const [row] = await query(
    `select
       (count(*) filter (where created_at > now() - interval '1 hour'))::int as calls,
       (count(*) filter (where ${failed} and created_at > now() - interval '1 hour'))::int as errors,
       coalesce(sum(dollars), 0)::float8 as dollars
     from traces
     where created_at > now() - interval '24 hours'`,
  );
  return z
    .object({ calls: z.number(), errors: z.number(), dollars: z.number() })
    .parse(row);
}
