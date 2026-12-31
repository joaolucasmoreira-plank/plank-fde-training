import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// This module is also run by Node directly, outside Next.js, from
// mcp/database.ts: import packages only, never `@/` paths.

/**
 * Runs one SQL statement with `$1` to `$n` parameters and returns its rows.
 * With `maxRows`, it returns at most that many and fetches no more from the
 * database.
 */
export type Query = (
  text: string,
  params?: readonly unknown[],
  options?: { maxRows?: number },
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

/** The most characters an answer holds before it is cut. */
export const MAX_ANSWER = 100_000;

/** A list of numbers, or a vector's text, longer than this is cut. */
const MAX_VALUES = 16;

/** How many of a long list's first values stay in the cut. */
const KEPT_VALUES = 4;

function cutList(values: readonly unknown[]): string {
  const kept = values.slice(0, KEPT_VALUES).join(", ");
  return `[${kept}, ... ${values.length} values]`;
}

// Bytes show as their size, and long lists of numbers, such as embeddings
// (an array, or pgvector's text), as their first values and their length.
function shrink(value: unknown): unknown {
  if (value instanceof Uint8Array) return `${value.byteLength} bytes`;
  if (Array.isArray(value)) {
    return value.length > MAX_VALUES &&
      value.every((v) => typeof v === "number")
      ? cutList(value)
      : value.map(shrink);
  }
  if (typeof value === "string" && /^\[[-+\d.eE, ]+\]$/.test(value)) {
    const values = value.slice(1, -1).split(",");
    return values.length > MAX_VALUES
      ? cutList(values.map((v) => v.trim()))
      : value;
  }
  if (typeof value === "object" && value !== null && !(value instanceof Date)) {
    // Not toJSON: a Buffer's would turn its bytes into a list of numbers.
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [key, shrink(v)]),
    );
  }
  return value;
}

function stringify(value: unknown): string {
  return JSON.stringify(
    shrink(value),
    // Postgres drivers return int8 columns as bigint, which JSON can't hold.
    (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v),
    2,
  );
}

// An answer over MAX_ANSWER is cut and wrapped, so it stays valid JSON. The
// wrapping escapes the text again, so the cut leaves room for that too.
function toJson(value: unknown): string {
  const text = stringify(value);
  if (text.length <= MAX_ANSWER) return text;
  const wrap = (length: number) =>
    JSON.stringify(
      {
        truncated: true,
        message: `The answer was ${text.length} characters, over the ${MAX_ANSWER} limit, so it was cut. Select fewer columns or rows, or aggregate.`,
        start: text.slice(0, length),
      },
      null,
      2,
    );
  let length = MAX_ANSWER;
  let answer = wrap(length);
  while (answer.length > MAX_ANSWER) {
    length = Math.floor((length * MAX_ANSWER) / answer.length) - 1;
    answer = wrap(length);
  }
  return answer;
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

/**
 * What the role `query` runs as could change in the database: every
 * privilege beyond reading, as one sentence each. Empty when it can only read.
 * Schemas Postgres manages itself are left out.
 */
export async function writeAccess(query: Query): Promise<string[]> {
  const [role] = await query(
    `select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
       pg_has_role(current_user, 'pg_write_all_data', 'usage') as write_all,
       pg_has_role(current_user, 'pg_write_server_files', 'usage') as write_files,
       pg_has_role(current_user, 'pg_execute_server_program', 'usage') as programs,
       has_database_privilege(current_database(), 'create') as create_schemas
     from pg_roles where rolname = current_user`,
  );
  const reasons = [
    [role.rolsuper, "It is a superuser."],
    [role.rolcreatedb, "It can create databases."],
    [role.rolcreaterole, "It can create roles."],
    [role.rolreplication, "It can start replication."],
    [role.rolbypassrls, "It bypasses row-level security."],
    [role.write_all, "It can write every table (pg_write_all_data)."],
    [role.write_files, "It can write files on the server."],
    [role.programs, "It can run programs on the server."],
    [role.create_schemas, "It can create schemas in this database."],
  ]
    .filter(([granted]) => granted === true)
    .map(([, reason]) => String(reason));

  const objects = await query(
    `select format('It can change %s %I.%I.', case c.relkind
         when 'S' then 'the sequence' else 'the table' end,
         n.nspname, c.relname) as reason
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ('pg_catalog', 'information_schema')
       and n.nspname not like 'pg\\_%'
       and (c.relkind in ('r', 'p', 'v', 'm', 'f')
            and has_table_privilege(c.oid,
              'insert, update, delete, truncate, references, trigger')
         or c.relkind = 'S' and has_sequence_privilege(c.oid, 'update'))
     union all
     select format('It can create objects in the schema %I.', nspname)
     from pg_namespace
     where nspname not in ('pg_catalog', 'information_schema')
       and nspname not like 'pg\\_%'
       and has_schema_privilege(oid, 'create')
     order by reason`,
  );
  return [...reasons, ...objects.map(({ reason }) => String(reason))];
}

/**
 * What the role `query` runs as can read of people's own data: one sentence
 * for each of `memories`, `memory_resets`, `page_copies`, `roles`, `people`, `service_keys` and `github_tokens` it can select from, in
 * any column. Counts every role it is a member of, even one it doesn't
 * inherit from, since it could switch to it. Empty when it can read none,
 * or when the tables don't exist.
 */
export async function privateAccess(query: Query): Promise<string[]> {
  const rows = await query(
    `select format('It can read public.%s.', t.name) as reason
     from (values ('memories'), ('memory_resets'), ('page_copies'), ('roles'), ('people'), ('service_keys'), ('github_tokens')) as t(name)
     where to_regclass('public.' || t.name) is not null
       and exists (
         select from pg_roles r
         where pg_has_role(current_user, r.oid, 'member')
           and has_any_column_privilege(r.oid,
             to_regclass('public.' || t.name), 'select'))
     order by t.name`,
  );
  return rows.map(({ reason }) => String(reason));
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
 * It runs whatever SQL the agent sends through `query`, so pass one that logs
 * in as a role that can only read: check it first with `writeAccess`.
 */
export function databaseServer(query: Query): McpServer {
  const server = new McpServer({ name: "workbot-database", version: "1.0.0" });
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    "query",
    {
      title: "Run a SQL query",
      description: `Runs one SQL statement on the WorkBot Postgres database and returns up to ${MAX_ROWS} rows as JSON, with \`truncated: true\` when there were more: then aggregate, filter or add a limit. The connection is read-only. Call \`schema\` first to see the tables and columns.`,
      inputSchema: z.object({
        sql: z.string().min(1).describe("One SQL statement, such as a select."),
      }),
      annotations: readOnly,
    },
    async ({ sql }) => {
      try {
        // One row past the limit says whether there were more.
        const rows = await query(sql, [], { maxRows: MAX_ROWS + 1 });
        return result({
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
          `select count(*)::int as count from public.${identifier(name)}`,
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
            `select * from public.${identifier(name)} limit ${SAMPLE_ROWS}`,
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
