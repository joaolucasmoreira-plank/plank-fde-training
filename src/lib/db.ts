import "server-only";

import { mkdir } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { config } from "./config.ts";
import { copyContacts } from "./document-contacts.ts";
import { schema } from "./schema.ts";

/** One row of a result, keyed by column name. */
export type Row = Record<string, unknown>;

type Run = (text: string, params: readonly unknown[]) => Promise<Row[]>;

/** An open database: how to run a statement, and how to close it. */
type Connection = { run: Run; close: () => Promise<void> };

// Kept on globalThis so `pnpm dev` keeps one database, and one connection
// pool, across module reloads.
const cache = globalThis as typeof globalThis & {
  workbotDatabase?: Promise<Run>;
};

/** Where the embedded database lives when DATABASE_URL is unset. */
function embeddedDataDir(): string {
  // Vercel's filesystem is read-only, so a deployment without a Postgres
  // server keeps its data in memory, per instance, until it restarts.
  if (config.environment !== "development") return "memory://";
  return path.join(process.cwd(), ".data", "pg");
}

/**
 * A database that was just connected to, as its owner, and how to go on as
 * `workbot_app`, once the schema has made it.
 */
type Database = { owner: Connection; stepDown: () => Promise<Connection> };

// The customer whose rows a connection reads and writes: the policy on every
// table (src/lib/schema.ts) compares it with the row's.
const tenant = `-c app.tenant=${config.customer}`;

async function connect(url: string | undefined): Promise<Database> {
  if (url?.startsWith("postgres://") || url?.startsWith("postgresql://")) {
    const { default: postgres } = await import("postgres");
    const open = (options: object): Connection => {
      // `create ... if not exists` reports a notice when the object exists.
      const sql = postgres(url, { onnotice: () => {}, ...options });
      return {
        run: async (text, params) =>
          Array.from(await sql.unsafe(text, params as never[])),
        close: () => sql.end(),
      };
    };
    // Settings go in `options`: Neon drops any other that it doesn't know,
    // without an error.
    const owner = open({ max: 1, connection: { options: tenant } });
    return {
      owner,
      stepDown: async () => {
        await owner.close();
        return open({
          connection: { options: `${tenant} -c role=workbot_app` },
          // Neon's direct address takes about 100 connections in all, so each
          // server takes few, and gives them back when idle.
          max: 5,
          idle_timeout: 20,
        });
      },
    };
  }

  const [{ PGlite }, { vector }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("@electric-sql/pglite-pgvector"),
  ]);
  const dataDir = url ?? embeddedDataDir();
  // PGlite creates its own folder, but not the folders above it.
  if (!dataDir.startsWith("memory://")) {
    await mkdir(path.dirname(dataDir), { recursive: true });
  }
  // pgvector, so the schema's `create extension vector` runs here too.
  const db = await PGlite.create(dataDir, { extensions: { vector } });
  const owner: Connection = {
    run: async (text, params) => (await db.query<Row>(text, [...params])).rows,
    close: () => db.close(),
  };
  await owner.run("select set_config('app.tenant', $1, false)", [
    config.customer,
  ]);
  return {
    owner,
    // An embedded database has one connection, so it changes role.
    stepDown: async () => {
      await owner.run("set role workbot_app", []);
      return owner;
    },
  };
}

/**
 * Fills an empty list of people (src/lib/people.ts) from AUTH_ALLOWED_EMAILS
 * and ADMIN_EMAILS, which it replaced, so whoever could sign in still can. An
 * address gives the name: ana.lima@example.com is Ana Lima. A whole domain
 * isn't a person, so it's left out. Delete this, and the 2 settings, once
 * every deployment has opened its database with it (WB-204).
 */
async function copyPeople(run: Run): Promise<void> {
  const { adminEmails, allowedEmails } = config;
  // With an admin, the list never empties again, so this runs once.
  if (adminEmails.length === 0) return;
  // The settings take addresses that the list, as sign-in, refuses.
  const isEmail = (email: string) =>
    z.email().max(254).safeParse(email).success;
  const people = allowedEmails.filter((email) => !email.startsWith("@"));
  const refused = [...adminEmails, ...people].filter((one) => !isEmail(one));
  if (refused.length > 0) {
    console.error(
      `Left out of the list of people, as invalid emails: ${refused.length}`,
    );
  }
  await run(
    `insert into people (email, name, level)
     select email, initcap(translate(split_part(email, '@', 1), '._-', '   ')),
       case when email = any($1::text[]) then 'admin' else 'agent' end
     from unnest($1::text[] || $2::text[]) as email
     where not exists (select from people)
     on conflict (tenant, email) do nothing`,
    [adminEmails.filter(isEmail), people.filter(isEmail)],
  );
}

async function open(): Promise<Run> {
  const { owner, stepDown } = await connect(config.databaseUrl);
  let current = owner;
  try {
    // Processes that open it at the same time take turns. Closing the owner's
    // connection lets the next one in.
    await owner.run(
      "select pg_advisory_lock(hashtextextended('workbot schema', 0))",
      [],
    );
    for (const statement of schema) await owner.run(statement, []);
    current = await stepDown();
    // As the owner, or for no customer, the policies might not apply.
    const [as] = await current.run(
      "select current_user as role, current_setting('app.tenant', true) as tenant",
      [],
    );
    if (as.role !== "workbot_app" || as.tenant !== config.customer) {
      throw new Error(
        `The database connected as ${as.role} for ${as.tenant || "no customer"}, not as workbot_app for ${config.customer}`,
      );
    }
    await copyContacts(current.run);
    await copyPeople(current.run);
  } catch (error) {
    // The next query opens a new connection, so don't leave this one open.
    await current.close().catch(() => {});
    throw error;
  }
  return current.run;
}

/**
 * Runs one SQL statement and returns its rows as objects. Pass values as
 * `$1` to `$n` in the text and in order in `params`, never inside the text.
 * The first call opens the database and runs the schema. It reads and writes
 * only the rows of the customer this build serves.
 */
export async function query<T extends Row = Row>(
  text: string,
  params: readonly unknown[] = [],
): Promise<T[]> {
  cache.workbotDatabase ??= open().catch((error: unknown) => {
    // Let the next call try again, e.g. once the server is up.
    cache.workbotDatabase = undefined;
    throw error;
  });
  const run = await cache.workbotDatabase;
  return (await run(text, params)) as T[];
}

/** A NUL, or half of a surrogate pair: Postgres refuses both in `jsonb` and `text`. */
const refused =
  /\0|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * The value with the characters Postgres refuses removed from every string,
 * and every key, in it. Nothing else changes, so a record that doesn't fit
 * its schema still fails.
 */
export function stripRefused<T>(value: T): T {
  if (typeof value === "string") return value.replace(refused, "") as T;
  if (Array.isArray(value)) return value.map(stripRefused) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key.replace(refused, ""),
        stripRefused(item),
      ]),
    ) as T;
  }
  return value;
}

/** Each of the words as a pattern for `ilike` that finds it anywhere in a text. */
export function likePatterns(words: string): string[] {
  return (
    stripRefused(words)
      .split(/\s+/)
      .filter(Boolean)
      // `%`, `_` and `\` mean something to ilike, so they're escaped.
      .map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`)
  );
}

/**
 * Why a connection failed, in words. A refused connection to `localhost` is
 * an AggregateError with an empty message, holding one error per address
 * tried (IPv6 and IPv4).
 */
export function reasonOf(error: unknown): string {
  if (error instanceof AggregateError && error.errors.length > 0) {
    return error.errors.map(reasonOf).join("; ");
  }
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

// Network errors from Node, and the ones the postgres client raises itself,
// that mean the server can't be reached.
const unreachableCodes = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "CONNECT_TIMEOUT",
  "CONNECTION_CLOSED",
  "CONNECTION_DESTROYED",
  "CONNECTION_ENDED",
]);

/**
 * Whether an error from `query` means the database didn't answer, so a route
 * should answer 503, rather than a bug a 500 should show. An error Postgres
 * sent back means it answered, unless its SQLSTATE is a connection failure
 * (class 08), a lack of resources such as connections (53), or a server that
 * is shutting down or not accepting connections yet (57P01 to 57P03).
 */
export function databaseUnavailable(error: unknown): boolean {
  if (error instanceof AggregateError) {
    return error.errors.length > 0 && error.errors.every(databaseUnavailable);
  }
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string") return false;
  if ("severity" in error) {
    return /^(08|53)/.test(code) || /^57P0[123]$/.test(code);
  }
  return unreachableCodes.has(code);
}

// The `select 1` a health check is waiting on, if any.
let pendingPing: Promise<void> | undefined;

/**
 * Whether the database answers `select 1` within `timeoutMs`. It never
 * throws: the reason it didn't answer goes to the server log, and the result
 * is false.
 *
 * A timeout doesn't stop the query, so while one is still waiting, later
 * checks wait on it instead of sending another. A database that stops
 * answering then holds at most one connection for health checks.
 */
export async function databaseReachable(timeoutMs = 3_000): Promise<boolean> {
  pendingPing ??= query("select 1")
    .then(() => {})
    .finally(() => {
      pendingPing = undefined;
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no answer within ${timeoutMs} ms`)),
      timeoutMs,
    );
  });
  try {
    await Promise.race([pendingPing, timeout]);
    return true;
  } catch (error) {
    console.error(`The database didn't answer select 1: ${reasonOf(error)}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}
