import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { databaseReachable, query } from "./db";

// Its own file, so a database made to hang here can't hold up other tests.

afterEach(() => {
  vi.restoreAllMocks();
});

describe("databaseReachable, when the database stops answering", () => {
  it("sends one select 1 at a time, and a new one once it's answered", async () => {
    await query("select 1"); // Open the database before it hangs.
    let answer = () => {};
    const ping = vi.spyOn(PGlite.prototype, "query").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ rows: [], fields: [] });
        }),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(
      await Promise.all(Array.from({ length: 5 }, () => databaseReachable(20))),
    ).toEqual([false, false, false, false, false]);
    expect(await databaseReachable(20)).toBe(false);
    expect(ping).toHaveBeenCalledTimes(1);

    answer();
    // The checks waiting on it get its answer, then the next sends a new one.
    expect(await databaseReachable(20)).toBe(true);
    expect(ping).toHaveBeenCalledTimes(1);
    expect(await databaseReachable(20)).toBe(true);
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it("logs that it timed out", async () => {
    vi.spyOn(PGlite.prototype, "query").mockImplementationOnce(
      () => new Promise(() => {}),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await databaseReachable(20)).toBe(false);
    expect(log).toHaveBeenCalledWith(
      "The database didn't answer select 1: no answer within 20 ms",
    );
  });
});
