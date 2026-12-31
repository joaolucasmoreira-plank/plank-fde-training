import { InngestTestEngine } from "@inngest/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as db from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { query } from "@/lib/db";
import { listNotifications } from "@/lib/notify";

import { watch } from "./watch";

// Every step runs for real against the embedded database, on traces written
// with SQL.

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { config: { ...actual.config, alertDailyDollars: 5 } };
});

beforeEach(async () => {
  await asOwner("truncate traces, notifications");
});

afterEach(() => {
  vi.useRealTimers();
});

/** Writes `count` traces, each costing `dollars`, from `minutes` ago. */
async function traces(
  count: number,
  { ok = true, stopped = false, dollars = 0, minutes = 5 } = {},
) {
  await query(
    `insert into traces (person, name, prompt, model, dollars, ok, stopped, created_at)
     select 'ana@example.com', 'chat', 'workbot/system@1', 'claude-haiku-5-5',
       $2, $3, $4, now() - make_interval(mins => $5)
     from generate_series(1, $1::int)`,
    [count, dollars, ok, stopped, minutes],
  );
}

const run = () =>
  new InngestTestEngine({
    function: watch,
    events: [{ name: "inngest/scheduled.timer", data: {} }],
  }).execute();

describe("watch", () => {
  it("deletes the web pages kept for over a day", async () => {
    await asOwner("truncate page_copies");
    await query(
      `insert into page_copies values
         ('ana@example.com', 'https://a.example/', 'Old', now() - interval '25 hours'),
         ('ana@example.com', 'https://b.example/', 'Kept', now())`,
    );

    await run();

    expect(await query("select text from page_copies")).toEqual([
      { text: "Kept" },
    ]);
  });

  it("still alerts when the old pages can't be deleted", async () => {
    await traces(1, { dollars: 6 });
    const real = db.query;
    const failing = vi
      .spyOn(db, "query")
      .mockImplementation((text, params) =>
        text.includes("page_copies")
          ? Promise.reject(new Error("lock timeout"))
          : real(text, params),
      );

    const { error } = await run();
    failing.mockRestore();

    expect(error).toBeDefined();
    expect(await listNotifications()).toHaveLength(1);
  });

  it("alerts operations about both the failures and the spend", async () => {
    await traces(9, { dollars: 0.5 });
    await traces(2, { ok: false });
    await traces(1, { dollars: 1, minutes: 23 * 60 });

    const { result, error } = await run();

    expect(error).toBeUndefined();
    expect(result).toEqual({ failing: true, overspent: true });
    expect(await listNotifications()).toEqual([
      expect.objectContaining({
        recipient: "team:operations",
        message: "2 of the last hour's 11 model calls failed.",
        link: "/admin/traces",
      }),
      expect.objectContaining({
        recipient: "team:operations",
        message:
          "Model calls cost $5.50 in the last 24 hours, over the limit of $5.",
        link: "/admin/traces",
      }),
    ]);
  });

  it.each([
    ["fewer than 10 calls", () => traces(9, { ok: false })],
    [
      "exactly 10% failing",
      async () => {
        await traces(18);
        await traces(2, { ok: false });
      },
    ],
    ["calls a person stopped", () => traces(11, { stopped: true })],
    ["failures over an hour old", () => traces(11, { ok: false, minutes: 61 })],
    // As floats, 50 times 0.1 doesn't add up to exactly 5.
    ["spend of exactly the limit", () => traces(50, { dollars: 0.1 })],
    [
      "spend over a day old",
      () => traces(1, { dollars: 6, minutes: 24 * 60 + 1 }),
    ],
  ])("stays quiet about %s", async (_, write) => {
    await write();

    const { result, error } = await run();

    expect(error).toBeUndefined();
    expect(result).toEqual({ failing: false, overspent: false });
    expect(await listNotifications()).toEqual([]);
  });

  it("reads the traces in at most 2 queries", async () => {
    await traces(3, { dollars: 1 });
    const spy = vi.spyOn(db, "query");

    await run();

    const reads = spy.mock.calls.filter(([sql]) => /\btraces\b/.test(sql));
    spy.mockRestore();
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.length).toBeLessThanOrEqual(2);
  });

  it("says how far over the limit, to the fraction of a cent", async () => {
    await traces(1, { dollars: 5.001 });

    await run();

    expect(await listNotifications()).toEqual([
      expect.objectContaining({
        message:
          "Model calls cost $5.001 in the last 24 hours, over the limit of $5.",
      }),
    ]);
  });

  it("alerts once an hour about failures and once a day about spend", async () => {
    // The embedded database reads the same faked clock.
    const at = async (time: string) => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(time) });
      await traces(11, { ok: false, dollars: 1 });
      await run();
      return (await listNotifications()).map(({ message }) =>
        message.includes("failed") ? "failures" : "spend",
      );
    };

    const first = ["failures", "spend"];
    expect(await at("2026-12-18T22:00:00Z")).toEqual(first);
    expect(await at("2026-12-18T22:59:59Z")).toEqual(first);
    expect(await at("2026-12-18T23:00:00Z")).toEqual([...first, "failures"]);
    expect(await at("2026-12-19T00:00:00Z")).toEqual([
      ...first,
      "failures",
      ...first,
    ]);
  });
});
