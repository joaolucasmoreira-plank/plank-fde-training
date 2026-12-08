import "server-only";

import { mkdir } from "node:fs/promises";
import path from "node:path";

import { config } from "@/lib/config";
import { schema } from "@/lib/schema";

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

async function connect(url: string | undefined): Promise<Connection> {
  if (url?.startsWith("postgres://") || url?.startsWith("postgresql://")) {
    const { default: postgres } = await import("postgres");
    // `create ... if not exists` reports a notice when the object exists.
    const sql = postgres(url, { onnotice: () => {} });
    return {
      run: async (text, params) =>
        Array.from(await sql.unsafe(text, params as never[])),
      close: () => sql.end(),
    };
  }

  const { PGlite } = await import("@electric-sql/pglite");
  const dataDir = url ?? embeddedDataDir();
  // PGlite creates its own folder, but not the folders above it.
  if (!dataDir.startsWith("memory://")) {
    await mkdir(path.dirname(dataDir), { recursive: true });
  }
  const db = await PGlite.create(dataDir);
  return {
    run: async (text, params) => (await db.query<Row>(text, [...params])).rows,
    close: () => db.close(),
  };
}

async function open(): Promise<Run> {
  const { run, close } = await connect(config.databaseUrl);
  try {
    for (const statement of schema) await run(statement, []);
  } catch (error) {
    // The next query opens a new connection, so don't leave this one open.
    await close().catch(() => {});
    throw error;
  }
  return run;
}

/**
 * Runs one SQL statement and returns its rows as objects. Pass values as
 * `$1` to `$n` in the text and in order in `params`, never inside the text.
 * The first call opens the database and runs the schema.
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
