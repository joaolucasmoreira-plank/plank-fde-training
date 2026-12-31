import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as db from "./db";
import { asOwner } from "./test-database";
import { query } from "./db";
import {
  deleteOldPages,
  pageReads,
  readKeptPage,
  type Reader,
} from "./page-cache";

const url = "https://example.com/prices?key=private";
const hashOf = (link: string) =>
  createHash("sha256").update(link).digest("hex");
const minute = 60;
const hour = 60 * minute;

/** A site whose page says `text`, or answers 500 without one. */
const site = (text?: string) =>
  vi.fn<typeof globalThis.fetch>(async () =>
    text === undefined
      ? new Response("Broken", { status: 500 })
      : new Response(text, { headers: { "content-type": "text/plain" } }),
  );

let pending: Promise<void>[] = [];
/** Waits for what a read left running, as Next.js's `after` does. */
const settled = async () => {
  await Promise.all(pending);
  pending = [];
};
const person = (email: string): Reader => ({
  person: email,
  keepAlive: (saved) => void pending.push(saved),
});
const ana = person("ana@example.com");

/** Makes every copy, and what was fetched, `seconds` older. */
const age = (seconds: number) =>
  query(
    `update page_copies set fetched_at = fetched_at - make_interval(secs => $1)`,
    [seconds],
  );

const outcomes = async () =>
  (await query("select outcome, age from page_reads order by id")).map(
    ({ outcome, age }) => [outcome, age],
  );

beforeEach(() => asOwner("truncate page_copies, page_reads"));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("readKeptPage", () => {
  it("fetches a page once in an hour, and logs a miss and a hit", async () => {
    const fetch = site("Widgets: $5");

    const first = await readKeptPage(url, { fetch, reader: ana });
    await settled();
    await age(12 * minute);
    const second = await readKeptPage(
      "https://EXAMPLE.com/prices?key=private#top",
      { fetch, reader: ana },
    );
    await settled();

    expect(first).toMatch(
      /^\[Fetched at \d\d:\d\d UTC on \d+ \w+ \d{4}, just before this read\.\]\n\nWidgets: \$5$/,
    );
    expect(second).toContain("12 minutes before this read");
    expect(second).toContain("Widgets: $5");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await outcomes()).toEqual([
      ["miss", null],
      ["hit", expect.toSatisfy((age: number) => age >= 720 && age < 730)],
    ]);
  });

  it("answers a stale read at once, replaces the copy after the reply ends, then uses the new one", async () => {
    await readKeptPage(url, { fetch: site("Old"), reader: ana });
    await settled();
    await age(2 * hour);

    const gate = Promise.withResolvers<Response>();
    const slow = vi.fn(async (_: unknown, init?: RequestInit) => {
      const response = await gate.promise;
      init?.signal?.throwIfAborted();
      return response;
    }) as unknown as typeof globalThis.fetch;
    const reply = new AbortController();
    const stale = await readKeptPage(url, {
      fetch: slow,
      reader: ana,
      signal: reply.signal,
    });
    expect(stale).toContain("2 hours before this read");
    expect(stale).toContain("Old");

    reply.abort();
    gate.resolve(
      new Response("New", { headers: { "content-type": "text/plain" } }),
    );
    await settled();

    const unused = site("Unused");
    const next = await readKeptPage(url, { fetch: unused, reader: ana });
    await settled();
    expect(next).toContain("New");
    expect(next).toContain("just before this read");
    expect(unused).not.toHaveBeenCalled();
    expect((await outcomes()).map(([outcome]) => outcome)).toEqual([
      "miss",
      "stale",
      "hit",
    ]);
  });

  it("keeps the old copy when the page can't be fetched again, and doesn't say which page", async () => {
    await readKeptPage(url, { fetch: site("Old"), reader: ana });
    await settled();
    await age(2 * hour);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await readKeptPage(url, { fetch: site(), reader: ana });
    await settled();

    expect(await query("select text from page_copies")).toEqual([
      { text: "Old" },
    ]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/example|private/);
  });

  it("fetches a page again when its copy is over a day old", async () => {
    await readKeptPage(url, { fetch: site("Old"), reader: ana });
    await settled();
    await age(24 * hour);

    expect(
      await readKeptPage(url, { fetch: site("New"), reader: ana }),
    ).toContain("New");
    await settled();
    expect(await query("select text from page_copies")).toEqual([
      { text: "New" },
    ]);
  });

  it("never keeps a page that can't be read", async () => {
    await expect(
      readKeptPage(url, { fetch: site(), reader: ana }),
    ).rejects.toThrow("The page answered 500.");
    await settled();

    expect(await query("select * from page_copies")).toEqual([]);
    expect(await outcomes()).toEqual([["miss", null]]);
  });

  it("keeps a page for a reader with nothing to keep alive, as in the terminal", async () => {
    const fetch = site("Hi");
    const reader = { person: "terminal" };

    await readKeptPage(url, { fetch, reader });
    await vi.waitFor(async () =>
      expect(await query("select person from page_copies")).toEqual([reader]),
    );
    await readKeptPage(url, { fetch, reader });
    await vi.waitFor(async () => expect(await outcomes()).toHaveLength(2));

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("never gives a person a page another one read", async () => {
    await readKeptPage(url, { fetch: site("Ana's"), reader: ana });
    await settled();
    const fetch = site("Rui's");

    const text = await readKeptPage(url, {
      fetch,
      reader: person("rui@example.com"),
    });
    await settled();

    expect(text).toContain("Rui's");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
      await readKeptPage(url, { fetch: site("Unused"), reader: ana }),
    ).toContain("Ana's");
    await settled();
  });

  it("keeps and logs nothing without a known person, and still says when", async () => {
    const fetch = site("Hi");
    expect(await readKeptPage(url, { fetch })).toContain(
      "just before this read",
    );
    await readKeptPage(url, { fetch });

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await query("select * from page_copies")).toEqual([]);
    expect(await outcomes()).toEqual([]);
  });

  it("refuses an internal address even when it has a copy", async () => {
    const internal = "http://127.0.0.1/admin";
    await query("insert into page_copies values ($1, $2, 'Secret', now())", [
      ana.person,
      hashOf(internal),
    ]);

    await expect(readKeptPage(internal, { reader: ana })).rejects.toThrow(
      "is an internal address",
    );
    expect(await outcomes()).toEqual([]);
  });

  it("keeps a page with characters Postgres refuses", async () => {
    await readKeptPage(url, { fetch: site("a\0b"), reader: ana });
    await settled();
    expect(await query("select text from page_copies")).toEqual([
      { text: "ab" },
    ]);
  });

  it("never saves the link, which can hold a private key", async () => {
    await readKeptPage(url, { fetch: site("Hi"), reader: ana });
    await settled();
    const saved = JSON.stringify([
      await query("select * from page_copies"),
      await query("select * from page_reads"),
    ]);
    expect(saved).toContain("Hi");
    expect(saved).not.toMatch(/example\.com\/|private/);
  });

  it("dates a copy from yesterday", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-30T01:05Z") });
    await query(
      "insert into page_copies values ($1, $2, 'Old', '2026-12-29T14:02Z')",
      [ana.person, hashOf(url)],
    );

    expect(await readKeptPage(url, { fetch: site("New"), reader: ana })).toBe(
      "[Fetched at 14:02 UTC on 29 December 2026, 11 hours before this read.]\n\nOld",
    );
    await settled();
  });

  it("fetches the page when the database fails", async () => {
    vi.spyOn(db, "query").mockRejectedValue(new Error("connect ECONNREFUSED"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(
      await readKeptPage(url, { fetch: site("Hi"), reader: ana }),
    ).toContain("Hi");
    await settled();
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/example|private/);
  });

  it("fetches the page when the database doesn't answer in 2 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const slow = vi.spyOn(db, "query").mockReturnValue(new Promise(() => {}));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const reading = readKeptPage(url, { fetch: site("Hi"), reader: ana });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await reading).toContain("Hi");
    // The lookup may still hold a connection, so nothing else is sent.
    expect(slow).toHaveBeenCalledTimes(1);
  });
});

it("deletes only the copies over a day old", async () => {
  await query(
    `insert into page_copies values
       ('ana@example.com', 'https://a.example/', 'Old', now() - interval '25 hours'),
       ('ana@example.com', 'https://b.example/', 'Kept', now() - interval '23 hours')`,
  );
  await deleteOldPages();
  expect(await query("select text from page_copies")).toEqual([
    { text: "Kept" },
  ]);
});

it("counts the last day's reads, and the median age of the copies used", async () => {
  expect(await pageReads()).toEqual({ reads: 0, hits: 0, stale: 0, age: null });
  await query(
    `insert into page_reads (outcome, age, created_at) values
       ('miss', null, now()), ('hit', 60, now()), ('hit', 720, now()),
       ('stale', 7200, now()), ('hit', 5, now() - interval '25 hours')`,
  );
  expect(await pageReads()).toEqual({ reads: 4, hits: 2, stale: 1, age: 720 });
});
