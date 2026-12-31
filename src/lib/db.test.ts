import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { describe, expect, it, vi } from "vitest";

import { databaseReachable, databaseUnavailable, query, reasonOf } from "./db";
import { asOwner } from "./test-database";
import { schema } from "./schema";

describe("query", () => {
  it("returns the rows as objects keyed by column", async () => {
    expect(await query("select 1 as one, 'two' as two")).toEqual([
      { one: 1, two: "two" },
    ]);
  });

  it("passes $1 to $n as values, never as SQL", async () => {
    const text = "'); drop table requests; --";

    expect(
      await query("select $1::text as text, $2::int + 1 as next", [text, 41]),
    ).toEqual([{ text, next: 42 }]);
    expect(await query("select count(*)::int as n from requests")).toEqual([
      { n: 0 },
    ]);
  });

  it("returns no rows for a statement that returns none", async () => {
    expect(await query("select 1 where false")).toEqual([]);
  });

  it("rejects invalid SQL, and keeps working after", async () => {
    await expect(query("select from nowhere at all")).rejects.toThrow();
    expect(await query("select 1 as ok")).toEqual([{ ok: 1 }]);
  });

  it("runs the schema when it opens, so the requests table exists", async () => {
    const columns = await query<{ name: string }>(
      `select column_name as name from information_schema.columns
       where table_name = 'requests' order by ordinal_position`,
    );

    expect(columns.map(({ name }) => name)).toEqual([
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
  });

  it("can run the schema again without error", async () => {
    await asOwner(...schema);
  });

  it("lets a database made before a team was added take it", async () => {
    await asOwner("truncate requests cascade");
    await asOwner(
      `alter table requests drop constraint "requests_team_check_fieldstone-supply"`,
    );
    await asOwner(`alter table requests
      add constraint "requests_team_check_fieldstone-supply"
      check (team in ('operations', 'engineering', 'finance', 'people', 'it'))`);
    const insert = () =>
      query(
        `insert into requests (title, details, team, priority)
         values ('Broken chairs', 'Three arrived broken.', 'support', 'high')`,
      );
    await expect(insert()).rejects.toThrow();

    await asOwner(...schema);

    await insert();
    await asOwner("truncate requests cascade");
  });

  it("moves an older database's tickets and gives its documents' contacts, once", async () => {
    const cache = globalThis as { workbotDatabase?: unknown };
    const shared = cache.workbotDatabase;
    const older = await PGlite.create("memory://", { extensions: { vector } });
    const create = vi.spyOn(PGlite, "create").mockResolvedValue(older as never);
    const open = async () => {
      cache.workbotDatabase = undefined;
      // As a new connection would be.
      await older.query("reset role");
      return [
        await query("select xmin::text, id, source from shared_tickets"),
        await query("select xmin::text, id, company from contacts"),
      ];
    };
    try {
      await open();
      await query(
        `with request as (
           insert into requests (title, details, team, priority)
           values ('Pay it', 'An invoice.', 'finance', 'normal') returning id
         )
         insert into documents (request_id, kind, name, data, confidence, review)
         select id, 'invoice', 'a.pdf', $1::text::jsonb, '{}', '[]' from request`,
        [
          JSON.stringify({
            vendor: "Acme",
            number: null,
            issueDate: null,
            dueDate: null,
            currency: null,
            lines: [],
            subtotal: null,
            tax: null,
            total: null,
            terms: null,
          }),
        ],
      );
      await query(
        `insert into tickets (source, number, title, body, state, labels, link, updated_at)
         values ('a/b', 1, 'Old', '', 'open', '[]', 'https://github.com/a/b/issues/1', now())`,
      );

      const first = await open();

      expect(first[0].map(({ source }) => source).sort()).toEqual([
        "github",
        "workbot",
      ]);
      expect(first[1]).toEqual([expect.objectContaining({ company: "Acme" })]);
      expect(await open()).toEqual(first);
    } finally {
      cache.workbotDatabase = shared;
      create.mockRestore();
      await older.close();
    }
  });

  it("keeps one database across module reloads", async () => {
    await query("create temporary table reload_check (n int)");

    vi.resetModules();
    const reloaded = await import("./db");

    expect(
      await reloaded.query("select count(*)::int as n from reload_check"),
    ).toEqual([{ n: 0 }]);
  });
});

describe("databaseReachable", () => {
  it("is true when the database answers select 1", async () => {
    expect(await databaseReachable()).toBe(true);
  });
});

/** An error as Postgres sends it back, with its SQLSTATE. */
function serverError(code: string) {
  return Object.assign(new Error(`server said ${code}`), {
    severity: "ERROR",
    code,
  });
}

/** An error as Node raises it for a failed connection. */
function networkError(code: string, message = `connect ${code}`) {
  return Object.assign(new Error(message), { code });
}

describe("databaseUnavailable", () => {
  it("is true for a server that can't be reached", () => {
    expect(databaseUnavailable(networkError("ECONNREFUSED"))).toBe(true);
    expect(databaseUnavailable(networkError("ETIMEDOUT"))).toBe(true);
    expect(databaseUnavailable(networkError("CONNECTION_CLOSED"))).toBe(true);
    expect(
      databaseUnavailable(
        new AggregateError([
          networkError("ECONNREFUSED"),
          networkError("ECONNREFUSED"),
        ]),
      ),
    ).toBe(true);
  });

  it("is true for a server that answers it can't take the query now", () => {
    expect(databaseUnavailable(serverError("08006"))).toBe(true);
    expect(databaseUnavailable(serverError("53300"))).toBe(true);
    expect(databaseUnavailable(serverError("57P01"))).toBe(true);
    expect(databaseUnavailable(serverError("57P03"))).toBe(true);
  });

  it("is false for an error from a database that answered", async () => {
    const missingColumn = await query("select nope from requests").catch(
      (error: unknown) => error,
    );

    expect(databaseUnavailable(missingColumn)).toBe(false);
    expect(databaseUnavailable(serverError("42703"))).toBe(false);
    expect(databaseUnavailable(serverError("57014"))).toBe(false);
  });

  it("is false for anything else", () => {
    expect(databaseUnavailable(new Error("a bug"))).toBe(false);
    expect(databaseUnavailable(new AggregateError([]))).toBe(false);
    expect(databaseUnavailable("not an error")).toBe(false);
  });
});

describe("reasonOf", () => {
  it("lists each address a refused connection tried", () => {
    const refused = new AggregateError([
      networkError("ECONNREFUSED", "connect ECONNREFUSED ::1:5432"),
      networkError("ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:5432"),
    ]);

    expect(refused.message).toBe("");
    expect(reasonOf(refused)).toBe(
      "connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432",
    );
  });
});
