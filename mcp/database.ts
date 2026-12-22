// The WorkBot database MCP server, served on stdio for Claude Code
// (.mcp.json). Node runs this file directly, outside Next.js, so it reads its
// own environment instead of src/lib/config.ts:
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON mcp/database.ts
//
// (package.json doesn't declare ES modules, so Node detects them in these
// files and would warn about it on every start.)
//
// It needs MCP_DATABASE_URL, a postgres:// URL that logs in as a role that can
// only read, from the environment or from .env.local. mcp/database-role.sql
// creates one. It never falls back to the app's DATABASE_URL, which can write,
// and it refuses to start if the role can change anything.

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import postgres from "postgres";

import {
  databaseServer,
  memoryAccess,
  writeAccess,
} from "../src/mcp/database.ts";

// stdout carries the protocol, so messages go to stderr. Never print the URL:
// it may hold a password.
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

try {
  // Variables already set in the environment win over the file.
  process.loadEnvFile(new URL("../.env.local", import.meta.url));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const url = process.env.MCP_DATABASE_URL;
if (!url?.startsWith("postgres://") && !url?.startsWith("postgresql://")) {
  fail(
    "The database MCP server needs MCP_DATABASE_URL set to a postgres:// or postgresql:// URL for a read-only role, in the environment or in .env.local. mcp/database-role.sql creates the role.",
  );
}

const sql = postgres(url, {
  max: 1,
  onnotice: () => {},
  connection: {
    application_name: "workbot-mcp",
    default_transaction_read_only: true,
    statement_timeout: 10_000,
  },
});

// Every statement runs in its own read-only transaction, so a statement that
// changes the session's default can't make the next one writable. The
// extended protocol (`simple: false`) refuses more than one statement, which
// the simple protocol, postgres.js's default without parameters, would run.
// With maxRows, a cursor reads one batch, and the database stops there.
async function query(
  text: string,
  params: readonly unknown[] = [],
  { maxRows }: { maxRows?: number } = {},
): Promise<Record<string, unknown>[]> {
  return sql.begin("read only", async (tx) => {
    const statement = tx.unsafe(text, params as never[], { simple: false });
    if (maxRows === undefined) return Array.from(await statement);
    for await (const rows of statement.cursor(maxRows)) return rows;
    return [];
  });
}

let reasons: string[];
let secrets: string[];
try {
  reasons = await writeAccess(query);
  secrets = await memoryAccess(query);
} catch (error) {
  await sql.end();
  fail(
    `The database MCP server couldn't check MCP_DATABASE_URL's role: ${error instanceof Error ? error.message : String(error)}`,
  );
}
if (reasons.length > 0) {
  await sql.end();
  fail(
    [
      "The database MCP server won't start: the role in MCP_DATABASE_URL can change the database, and it must only read.",
      ...reasons.map((reason) => `- ${reason}`),
      "mcp/database-role.sql creates a role that can only read.",
    ].join("\n"),
  );
}

if (secrets.length > 0) {
  await sql.end();
  fail(
    [
      "The database MCP server won't start: the role in MCP_DATABASE_URL can read what people told WorkBot about themselves, and it must not.",
      ...secrets.map((reason) => `- ${reason}`),
      "mcp/database-role.sql creates a role that can't.",
    ].join("\n"),
  );
}

await databaseServer(query).connect(new StdioServerTransport());
