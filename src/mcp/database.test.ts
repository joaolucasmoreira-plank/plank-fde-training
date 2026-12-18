import { PGlite } from "@electric-sql/pglite";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { createRequest } from "@/lib/requests/store";

import {
  databaseServer,
  MAX_ROWS,
  type Query,
  SAMPLE_ROWS,
  writeAccess,
} from "./database";

let client: Client;

beforeEach(async () => {
  await query("truncate requests cascade");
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
      expect(text).toContain(
        "The tables are: chunks, documents, inbox, memories, memory_resets, notes, notifications, prompts, rate_limits, recordings, reports, requests, traces.",
      );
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
      expect("text" in content && JSON.parse(content.text)).toEqual([
        "chunks",
        "documents",
        "inbox",
        "memories",
        "memory_resets",
        "notes",
        "notifications",
        "prompts",
        "rate_limits",
        "recordings",
        "reports",
        "requests",
        "traces",
      ]);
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
