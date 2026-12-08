import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// This module is also run by Node directly, outside Next.js, from
// mcp/database.ts: import packages only, never `@/` paths.

/** Runs one SQL statement with `$1` to `$n` parameters and returns its rows. */
export type Query = (
  text: string,
  params?: readonly unknown[],
) => Promise<Record<string, unknown>[]>;

/** The most rows the `query` tool returns. */
export const MAX_ROWS = 100;

/** How many rows `describe-table` shows as a sample. */
export const SAMPLE_ROWS = 5;

const constraintTypes: Record<string, string> = {
  c: "check",
  f: "foreign key",
  p: "primary key",
  u: "unique",
  x: "exclusion",
};

// Postgres drivers return int8 columns as bigint, which JSON can't hold.
function toJson(value: unknown): string {
  return JSON.stringify(
    value,
    (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v),
    2,
  );
}

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: toJson(value) }] };
}

function failure(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Quotes a name for use as an SQL identifier. */
function identifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

async function tables(query: Query): Promise<string[]> {
  const rows = await query(
    `select table_name as name from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE'
     order by table_name`,
  );
  return rows.map(({ name }) => String(name));
}

async function columns(query: Query, table?: string) {
  return query(
    `select table_name as "table", column_name as name, data_type as type,
       is_nullable = 'YES' as nullable, column_default as "default"
     from information_schema.columns
     where table_schema = 'public' and ($1::text is null or table_name = $1)
     order by table_name, ordinal_position`,
    [table ?? null],
  );
}

async function constraints(query: Query) {
  const rows = await query(
    `select rel.relname as "table", con.conname as name,
       con.contype::text as type, pg_get_constraintdef(con.oid) as definition
     from pg_constraint con
     join pg_class rel on rel.oid = con.conrelid
     join pg_namespace ns on ns.oid = rel.relnamespace
     where ns.nspname = 'public' and con.contype::text in ('c', 'f', 'p', 'u', 'x')
     order by rel.relname, con.conname`,
  );
  return rows.map((row) => ({
    ...row,
    type: constraintTypes[String(row.type)],
  }));
}

/**
 * An MCP server that lets an agent read a Postgres database: the tools
 * `query`, `schema` and `describe-table`, and the resource `db://tables`.
 * It runs whatever `query` it's given, so pass one on a read-only connection.
 */
export function databaseServer(query: Query): McpServer {
  const server = new McpServer({ name: "workbot-database", version: "1.0.0" });
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    "query",
    {
      title: "Run a SQL query",
      description: `Runs one SQL statement on the WorkBot Postgres database and returns up to ${MAX_ROWS} rows as JSON. The connection is read-only. Call \`schema\` first to see the tables and columns.`,
      inputSchema: z.object({
        sql: z.string().min(1).describe("One SQL statement, such as a select."),
      }),
      annotations: readOnly,
    },
    async ({ sql }) => {
      try {
        const rows = await query(sql);
        return result({
          rowCount: rows.length,
          rows: rows.slice(0, MAX_ROWS),
          truncated: rows.length > MAX_ROWS,
        });
      } catch (error) {
        return failure(`The query failed: ${messageOf(error)}`);
      }
    },
  );

  server.registerTool(
    "schema",
    {
      title: "Database schema",
      description:
        "Lists every table's columns (name, type, nullable, default) and constraints (primary keys, foreign keys, unique and check constraints).",
      annotations: readOnly,
    },
    async () => {
      try {
        return result({
          columns: await columns(query),
          constraints: await constraints(query),
        });
      } catch (error) {
        return failure(`Reading the schema failed: ${messageOf(error)}`);
      }
    },
  );

  server.registerTool(
    "describe-table",
    {
      title: "Describe a table",
      description: `Returns one table's columns, its row count and ${SAMPLE_ROWS} sample rows.`,
      inputSchema: z.object({
        table: z
          .string()
          .min(1)
          .describe("The table's name, such as requests."),
      }),
      annotations: readOnly,
    },
    async ({ table }) => {
      try {
        const known = await tables(query);
        // Only a name from the catalog ever goes into the SQL text.
        const name = known.find((candidate) => candidate === table);
        if (name === undefined) {
          return failure(
            `There is no table named ${JSON.stringify(table)}. The tables are: ${known.join(", ") || "none"}.`,
          );
        }
        const [{ count }] = await query(
          `select count(*)::int as count from ${identifier(name)}`,
        );
        return result({
          table: name,
          columns: (await columns(query, name)).map((column) => ({
            name: column.name,
            type: column.type,
            nullable: column.nullable,
            default: column.default,
          })),
          rowCount: count,
          sampleRows: await query(
            `select * from ${identifier(name)} limit ${SAMPLE_ROWS}`,
          ),
        });
      } catch (error) {
        return failure(`Describing the table failed: ${messageOf(error)}`);
      }
    },
  );

  server.registerResource(
    "tables",
    "db://tables",
    {
      title: "Tables",
      description: "The names of the tables in the WorkBot database.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: toJson(await tables(query)),
        },
      ],
    }),
  );

  return server;
}
