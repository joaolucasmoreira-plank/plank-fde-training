import { describe, expect, it, vi } from "vitest";

import { databaseReachable, query } from "./db";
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
    ]);
  });

  it("can run the schema again without error", async () => {
    for (const statement of schema) await query(statement);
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
