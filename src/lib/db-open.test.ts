import { PGlite } from "@electric-sql/pglite";
import { expect, it, vi } from "vitest";

// A schema that can be made to fail, so opening the database fails after it
// has connected.
const schema = vi.hoisted(() => [] as string[]);
vi.mock("./schema", () => ({ schema }));
// It reads the real schema's documents, which this one doesn't have.
vi.mock("./document-contacts", () => ({ copyContacts: async () => {} }));

it("closes the database when the schema fails, then opens it again on the next query", async () => {
  // Which database ran each statement.
  const ranOn = new Map<string, PGlite>();
  const original = PGlite.prototype.query;
  vi.spyOn(PGlite.prototype, "query").mockImplementation(function (
    this: PGlite,
    ...args: Parameters<PGlite["query"]>
  ) {
    ranOn.set(args[0], this);
    return original.apply(this, args);
  });
  schema.splice(0, schema.length, "create table broken (");
  const { query } = await import("./db");

  await expect(query("select 1 as ok")).rejects.toThrow();
  expect(ranOn.get("create table broken (")?.closed).toBe(true);

  schema.splice(0, schema.length, "create table if not exists fixed (n int)");
  expect(await query("select 1 as ok")).toEqual([{ ok: 1 }]);
  expect(ranOn.get("select 1 as ok")?.closed).toBe(false);
  // It boots the embedded database twice, which can pass 5 seconds when every
  // test file runs at once.
}, 15_000);
