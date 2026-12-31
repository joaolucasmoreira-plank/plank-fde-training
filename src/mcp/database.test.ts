import { PGlite } from "@electric-sql/pglite";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { entities } from "@/lib/entities";
import { tableOf } from "@/lib/entity";
import { createRequest } from "@/lib/requests/store";

import {
  databaseServer,
  MAX_ANSWER,
  MAX_ROWS,
  privateAccess,
  type Query,
  SAMPLE_ROWS,
  writeAccess,
} from "./database";

let client: Client;

/** Every table, those of the generated entities included. */
const tables = [
  "chunks",
  "contacts",
  "documents",
  "filings",
  "inbox",
  "github_tokens",
  "memories",
  "memory_resets",
  "notes",
  "notifications",
  "page_copies",
  "page_reads",
  "people",
  "prompts",
  "rate_limits",
  "recordings",
  "reports",
  "requests",
  "roles",
  "service_keys",
  "services",
  "shared_tickets",
  "syncs",
  "ticket_drafts",
  "ticket_log",
  "tickets",
  "traces",
  ...entities.map(tableOf),
].sort();

beforeEach(async () => {
  await asOwner("truncate requests cascade");
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await databaseServer(query).connect(serverTransport);
  client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientTransport);
});

afterEach(async () => {
  await client.close();
});

type ToolResult = {
  content: { type: string; text?: string }[];
  isError?: boolean;
};

async function call(name: string, args: Record<string, unknown> = {}) {
  const response = (await client.callTool({
    name,
    arguments: args,
  })) as ToolResult;
  const text = response.content[0]?.text ?? "";
  return { isError: response.isError ?? false, text };
}

/** Calls a tool that should succeed and returns its parsed JSON. */
async function callJson(name: string, args: Record<string, unknown> = {}) {
  const { isError, text } = await call(name, args);
  expect(isError, text).toBe(false);
  return JSON.parse(text);
}

const valid = {
  title: "Badge printer out of labels",
  details: "The printer at reception reports a feed error.",
  team: "it",
  priority: "high",
};

describe("the database MCP server", () => {
  it("offers the tools query, schema and describe-table, and the tables resource", async () => {
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name).sort()).toEqual([
      "describe-table",
      "query",
      "schema",
    ]);
    expect(tools.every(({ annotations }) => annotations?.readOnlyHint)).toBe(
      true,
    );

    const { resources } = await client.listResources();
    expect(resources.map(({ uri }) => uri)).toEqual(["db://tables"]);
  });

  describe("query", () => {
    it("answers a question about the data", async () => {
      await createRequest(valid);
      await createRequest({ ...valid, team: "finance" });
      await createRequest({ ...valid, team: "finance" });

      expect(
        await callJson("query", {
          sql: "select team, count(*)::int as count from requests group by team order by team",
        }),
      ).toEqual({
        rows: [
          { team: "finance", count: 2 },
          { team: "it", count: 1 },
        ],
        truncated: false,
      });
    });

    it(`returns at most ${MAX_ROWS} rows, and says when it cut some`, async () => {
      const answer = await callJson("query", {
        sql: `select n from generate_series(1, ${MAX_ROWS + 50}) as n`,
      });

      expect(answer.rows).toHaveLength(MAX_ROWS);
      expect(answer.rows.at(-1)).toEqual({ n: MAX_ROWS });
      expect(answer.truncated).toBe(true);
    });

    it(`asks for one row past ${MAX_ROWS}, so no more are fetched`, async () => {
      const spy = vi.fn<Query>(async () => []);
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await databaseServer(spy).connect(serverTransport);
      const spyClient = new Client({ name: "test", version: "1.0.0" });
      await spyClient.connect(clientTransport);

      await spyClient.callTool({
        name: "query",
        arguments: { sql: "select 1" },
      });
      await spyClient.close();

      expect(spy).toHaveBeenCalledWith("select 1", [], {
        maxRows: MAX_ROWS + 1,
      });
    });

    it("reports an invalid query as a tool error", async () => {
      const { isError, text } = await call("query", {
        sql: "select * from nowhere",
      });

      expect(isError).toBe(true);
      expect(text).toMatch(/^The query failed: .*nowhere/);
    });

    it("runs one statement only", async () => {
      await createRequest(valid);

      const { isError } = await call("query", {
        sql: "select 1; delete from requests",
      });

      expect(isError).toBe(true);
      expect(await query("select id from requests")).toHaveLength(1);
    });
  });

  describe("schema", () => {
    it("lists the columns and constraints of the requests table", async () => {
      const { columns, constraints } = await callJson("schema");

      expect(
        columns
          .filter((column: { table: string }) => column.table === "requests")
          .map(({ name }: { name: string }) => name),
      ).toEqual([
        "id",
        "title",
        "details",
        "team",
        "priority",
        "status",
        "created_at",
        "seq",
        "tenant",
      ]);
      expect(columns).toContainEqual(
        expect.objectContaining({
          table: "requests",
          name: "status",
          type: "text",
          nullable: false,
          default: "'open'::text",
        }),
      );
      expect(constraints).toContainEqual(
        expect.objectContaining({
          table: "requests",
          type: "primary key",
          definition: "PRIMARY KEY (id)",
        }),
      );
      expect(constraints).toContainEqual(
        expect.objectContaining({
          table: "requests",
          type: "check",
          definition: expect.stringContaining("team"),
        }),
      );
    });
  });

  describe("describe-table", () => {
    it(`returns the columns, the row count and ${SAMPLE_ROWS} sample rows`, async () => {
      for (let i = 1; i <= SAMPLE_ROWS + 2; i++) {
        await createRequest({ ...valid, title: `Request ${i}` });
      }

      const answer = await callJson("describe-table", { table: "requests" });

      expect(answer.table).toBe("requests");
      expect(answer.columns[0]).toEqual({
        name: "id",
        type: "uuid",
        nullable: false,
        default: "gen_random_uuid()",
      });
      expect(answer.rowCount).toBe(SAMPLE_ROWS + 2);
      expect(answer.sampleRows).toHaveLength(SAMPLE_ROWS);
      expect(answer.sampleRows[0]).toMatchObject({
        team: "it",
        priority: "high",
        status: "open",
      });
    });

    it("refuses a table that doesn't exist, and runs nothing it was sent", async () => {
      await createRequest(valid);

      const { isError, text } = await call("describe-table", {
        table: 'requests"; delete from requests; --',
      });

      expect(isError).toBe(true);
      expect(text).toContain(`The tables are: ${tables.join(", ")}.`);
      expect(await query("select id from requests")).toHaveLength(1);
    });
  });

  describe("the tables resource", () => {
    it("lists the tables at db://tables", async () => {
      const { contents } = await client.readResource({ uri: "db://tables" });

      expect(contents).toHaveLength(1);
      expect(contents[0]).toMatchObject({
        uri: "db://tables",
        mimeType: "application/json",
      });
      const [content] = contents;
      expect("text" in content && JSON.parse(content.text)).toEqual(tables);
    });
  });

  describe("privateAccess", () => {
    let db: PGlite;
    const as =
      (database: PGlite): Query =>
      async (text, params) =>
        (await database.query<Record<string, unknown>>(text, params as never[]))
          .rows;
    const readable = [
      "It can read public.github_tokens.",
      "It can read public.memories.",
      "It can read public.memory_resets.",
      "It can read public.page_copies.",
      "It can read public.people.",
      "It can read public.roles.",
      "It can read public.service_keys.",
    ];

    beforeEach(async () => {
      db = new PGlite();
      await db.exec(`
        create table memories (id serial primary key, fact text, secret text);
        create table memory_resets (id serial primary key);
        create table page_copies (id serial primary key);
        create table roles (email text, role text);
        create table people (email text, level text);
        create table service_keys (hash text);
        create table github_tokens (sealed text);
        create table notes (id serial primary key);
        create role reader;
        grant usage on schema public to reader;
        grant select on notes to reader;
      `);
    });

    afterEach(async () => {
      await db.close();
    });

    it("finds nothing for a role that can't read them", async () => {
      await db.exec("set role reader");

      expect(await privateAccess(as(db))).toEqual([]);
    });

    it("names a table the role can select", async () => {
      await db.exec("grant select on memories to reader; set role reader");

      expect(await privateAccess(as(db))).toEqual([readable[1]]);
    });

    it("counts a grant on only some columns", async () => {
      await db.exec(
        "grant select (fact) on memories to reader; set role reader",
      );

      expect(await privateAccess(as(db))).toEqual([readable[1]]);
    });

    it("counts a grant to public", async () => {
      await db.exec("grant select on memory_resets to public; set role reader");

      expect(await privateAccess(as(db))).toEqual([readable[2]]);
    });

    it("names the web pages people had WorkBot read", async () => {
      await db.exec("grant select on page_copies to reader; set role reader");

      expect(await privateAccess(as(db))).toEqual([readable[3]]);
    });

    it("names who holds each role", async () => {
      await db.exec("grant select on roles to reader; set role reader");

      expect(await privateAccess(as(db))).toEqual([readable[5]]);
    });

    it("names who may sign in", async () => {
      await db.exec("grant select on people to reader; set role reader");

      expect(await privateAccess(as(db))).toEqual([readable[4]]);
    });

    it("names the services' keys", async () => {
      await db.exec("grant select on service_keys to reader; set role reader");

      expect(await privateAccess(as(db))).toEqual([readable[6]]);
    });

    it("names people's GitHub tokens", async () => {
      await db.exec("grant select on github_tokens to reader; set role reader");

      expect(await privateAccess(as(db))).toEqual([readable[0]]);
    });

    it("counts pg_read_all_data", async () => {
      await db.exec("grant pg_read_all_data to reader; set role reader");

      expect(await privateAccess(as(db))).toEqual(readable);
    });

    it("counts a role it's a member of, even without inheriting", async () => {
      await db.exec(`
        create role keeper;
        grant select on memories to keeper;
        grant keeper to reader with inherit false;
        set role reader;
      `);

      expect(await privateAccess(as(db))).toEqual([readable[1]]);
    });

    it("accepts a database without the tables", async () => {
      await db.exec(
        "drop table memories, memory_resets, page_copies, roles, people, service_keys, github_tokens",
      );
      await db.exec("set role reader");

      expect(await privateAccess(as(db))).toEqual([]);
    });
  });

  describe("writeAccess", () => {
    let db: PGlite;
    const as =
      (database: PGlite): Query =>
      async (text, params) =>
        (await database.query<Record<string, unknown>>(text, params as never[]))
          .rows;

    beforeEach(async () => {
      db = new PGlite();
      await db.exec(`
        create table notes (id serial primary key, body text);
        create role reader;
        grant usage on schema public to reader;
        grant select on all tables in schema public to reader;
      `);
    });

    afterEach(async () => {
      await db.close();
    });

    it("finds nothing for a role that can only read", async () => {
      await db.exec("set role reader");

      expect(await writeAccess(as(db))).toEqual([]);
    });

    it("lists what a role could change", async () => {
      await db.exec(`
        grant insert on notes to reader;
        grant update on sequence notes_id_seq to reader;
        grant create on schema public to reader;
        set role reader;
      `);

      expect(await writeAccess(as(db))).toEqual([
        "It can change the sequence public.notes_id_seq.",
        "It can change the table public.notes.",
        "It can create objects in the schema public.",
      ]);
    });

    it("refuses a superuser, such as the app's own login", async () => {
      expect(await writeAccess(as(db))).toContain("It is a superuser.");
    });
  });
});

describe("what an answer holds", () => {
  /** Calls `tool` on a server whose database answers `rows`. */
  async function answerWith(
    rows: Record<string, unknown>[],
    tool: "query" | "describe-table" = "query",
  ) {
    const fake: Query = async (text) =>
      text.includes("information_schema.tables")
        ? [{ name: "inbox" }]
        : text.includes("count(*)")
          ? [{ count: rows.length }]
          : text.includes("information_schema.columns")
            ? []
            : rows;
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await databaseServer(fake).connect(serverTransport);
    const fakeClient = new Client({ name: "test", version: "1.0.0" });
    await fakeClient.connect(clientTransport);
    const response = (await fakeClient.callTool({
      name: tool,
      arguments: tool === "query" ? { sql: "select 1" } : { table: "inbox" },
    })) as ToolResult;
    await fakeClient.close();
    return JSON.parse(response.content[0]?.text ?? "");
  }

  it.each([
    ["a Buffer", () => Buffer.alloc(4_000_000, 7)],
    ["a Uint8Array", () => new Uint8Array(4_000_000).fill(7)],
  ])("shows %s as its size, from both tools", async (_, file) => {
    const rows = [{ name: "a.pdf", file: file() }];

    const queried = await answerWith(rows, "query");
    const described = await answerWith(rows, "describe-table");

    expect(queried.rows[0]).toEqual({ name: "a.pdf", file: "4000000 bytes" });
    expect(described.sampleRows[0]).toEqual({
      name: "a.pdf",
      file: "4000000 bytes",
    });
  });

  it("cuts a long embedding and shows its length", async () => {
    const vector = Array.from({ length: 1024 }, (_, i) => i / 1000);
    const asText = `[${vector.join(",")}]`;

    const answer = await answerWith([
      { as_array: vector, as_text: asText, short: [1, 2, 3] },
    ]);

    const [row] = answer.rows;
    expect(row.as_array).toContain("1024 values");
    expect(row.as_text).toContain("1024 values");
    expect(row.as_array.length).toBeLessThan(200);
    expect(row.as_text.length).toBeLessThan(200);
    expect(row.short).toEqual([1, 2, 3]);
  });

  it("still returns a bigint as a string", async () => {
    const answer = await answerWith([{ n: BigInt("9007199254740993") }]);

    expect(answer.rows[0]).toEqual({ n: "9007199254740993" });
  });

  it("cuts an answer over the set size, says so, and stays valid JSON", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      i,
      text: "x".repeat(5_000),
    }));

    const answer = await answerWith(rows);

    expect(answer.truncated).toBe(true);
    expect(answer.message).toMatch(/cut/i);
    expect(JSON.stringify(answer, null, 2).length).toBeLessThanOrEqual(
      MAX_ANSWER,
    );
  });

  it("keeps a cut answer full of quotes within the size, and still useful", async () => {
    const answer = await answerWith([{ text: '"\\'.repeat(MAX_ANSWER) }]);

    expect(answer.truncated).toBe(true);
    const { length } = JSON.stringify(answer, null, 2);
    expect(length).toBeLessThanOrEqual(MAX_ANSWER);
    expect(length).toBeGreaterThan(MAX_ANSWER * 0.8);
  });
});
