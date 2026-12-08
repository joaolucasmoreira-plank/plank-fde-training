// The WorkBot database MCP server, served on stdio for Claude Code
// (.mcp.json). Node runs this file directly, outside Next.js, so it reads its
// own environment instead of src/lib/config.ts:
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON mcp/database.ts
//
// (package.json doesn't declare ES modules, so Node detects them in these
// files and would warn about it on every start.)
//
// It needs DATABASE_URL, a postgres:// URL, from the environment or from
// .env.local. Everything it runs is read-only.

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import postgres from "postgres";

import { databaseServer } from "../src/mcp/database.ts";

try {
  // Variables already set in the environment win over the file.
  process.loadEnvFile(new URL("../.env.local", import.meta.url));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const url = process.env.DATABASE_URL;
if (!url?.startsWith("postgres://") && !url?.startsWith("postgresql://")) {
  // stdout carries the protocol, so messages go to stderr. Never print the
  // URL: it may hold a password.
  console.error(
    "The database MCP server needs DATABASE_URL set to a postgres:// or postgresql:// URL, in the environment or in .env.local.",
  );
  process.exit(1);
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
async function query(text: string, params: readonly unknown[] = []) {
  const rows = await sql.begin("read only", (tx) =>
    tx.unsafe(text, params as never[], { simple: false }),
  );
  return Array.from(rows);
}

await databaseServer(query).connect(new StdioServerTransport());
