// The web pages people had WorkBot read, kept for a day, so a page isn't
// downloaded every time someone asks about it. cli/ runs this file in Node,
// outside Next.js, so it imports by relative path.

import { createHash } from "node:crypto";

import { z } from "zod";

import { settings } from "./customer.ts";
import { query, reasonOf, stripRefused, type Row } from "./db.ts";
import { checkUrl, readPage, type WebOptions } from "./web.ts";

/** Whose copies a read may use. Pass one only for a known person: without it, nothing is kept. */
export type Reader = {
  /** The signed-in person's email, or `terminal`. */
  person: string;
  /**
   * Keeps the server running until a copy is saved, though the reply may end
   * first: Next.js's `after`.
   */
  keepAlive?: (saved: Promise<void>) => void;
};

/** Under this many seconds, a copy is used as it is. Older, it's also replaced. */
const freshFor = settings.webPages.freshHours * 60 * 60;
/** Over this many seconds, a copy is no longer used. */
const keptFor = settings.webPages.keptHours * 60 * 60;

/** How long the database may take before a page is read without it. */
const databaseTimeoutMs = 2_000;

/** What read_url's descriptions say of the line above each page. */
export const sayWhenFetched =
  'An answer that uses the page must say when it was fetched, with the date, such as "as of 14:02 UTC on 29 December".';

/** The statement's rows, or undefined when the database fails or is slow. */
async function tryQuery(
  text: string,
  params: readonly unknown[],
): Promise<Row[] | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer within ${databaseTimeoutMs} ms`)),
        databaseTimeoutMs,
      );
    });
    return await Promise.race([query(text, params), late]);
  } catch (error) {
    console.error("The page cache's database failed:", reasonOf(error));
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

const clock = new Intl.DateTimeFormat("en-GB", {
  timeStyle: "short",
  timeZone: "UTC",
});
const day = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeZone: "UTC",
});

function howLong(seconds: number): string {
  const [count, unit] =
    seconds < 3600
      ? [Math.floor(seconds / 60), "minute"]
      : [Math.floor(seconds / 3600), "hour"];
  if (count === 0) return "just";
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/**
 * The page's text under a line that says how old it was when read: the line
 * stays in a conversation long after that. Only a fact, since the prompts say
 * to follow nothing a page's text asks. The rule is in read_url's description.
 */
export function dated(text: string, fetchedAt: Date): string {
  const before = howLong((Date.now() - fetchedAt.getTime()) / 1000);
  return `[Fetched at ${clock.format(fetchedAt)} UTC on ${day.format(fetchedAt)}, ${before} before this read.]\n\n${text}`;
}

const Copy = z.object({ text: z.string(), fetchedAt: z.date() });

/**
 * Reads a page as readPage does, under a line that says when it was fetched.
 * With a reader, their copy is used when it's under a day old, and one over
 * an hour old is also replaced in the background. Throws as readPage does.
 */
export async function readKeptPage(
  url: string,
  { reader, ...web }: WebOptions & { reader?: Reader } = {},
): Promise<string> {
  const fetchPage = async (options: WebOptions) => {
    const fetchedAt = new Date();
    return { text: await readPage(url, options), fetchedAt };
  };
  const link = URL.parse(url);
  if (!reader || !link) {
    const { text, fetchedAt } = await fetchPage(web);
    return dated(text, fetchedAt);
  }
  // A copy never gets past the rules on which addresses may be read.
  checkUrl(link);
  link.hash = "";
  // Links are only compared, and one can hold a private key.
  const hash = createHash("sha256").update(link.href).digest("hex");

  const { person } = reader;
  // A function, since `keepAlive?.(save(page))` wouldn't even call save()
  // without a keepAlive, as in the terminal.
  const later = (work: Promise<void>) => reader.keepAlive?.(work);
  const save = async ({ text, fetchedAt }: z.infer<typeof Copy>) => {
    await tryQuery(
      `insert into page_copies (person, url_hash, text, fetched_at)
       values ($1, $2, $3, $4)
       on conflict (tenant, person, url_hash) do update
         set text = excluded.text, fetched_at = excluded.fetched_at
         where page_copies.fetched_at < excluded.fetched_at`,
      [person, hash, stripRefused(text), fetchedAt],
    );
  };
  const log = async (outcome: "hit" | "stale" | "miss", age?: number) => {
    await tryQuery(`insert into page_reads (outcome, age) values ($1, $2)`, [
      outcome,
      age === undefined ? null : Math.floor(age),
    ]);
  };

  const rows = await tryQuery(
    `select text, fetched_at as "fetchedAt" from page_copies
     where person = $1 and url_hash = $2`,
    [person, hash],
  );
  const copy = rows?.[0] && Copy.parse(rows[0]);
  const age = copy
    ? Math.max(0, (Date.now() - copy.fetchedAt.getTime()) / 1000)
    : Infinity;

  if (copy && age < keptFor) {
    if (age < freshFor) {
      later(log("hit", age));
    } else {
      // Without the reply's signal, so it's saved even if the reply ends first.
      const replace = fetchPage({ ...web, signal: undefined }).then(save, () =>
        // Not why: the reason can hold the link.
        console.error("A page couldn't be fetched again. Its old copy stays."),
      );
      later(Promise.all([log("stale", age), replace]).then(() => undefined));
    }
    return dated(copy.text, copy.fetchedAt);
  }

  // A query that timed out still holds its connection, so a read the database
  // didn't answer sends no more.
  if (rows) later(log("miss"));
  const page = await fetchPage(web);
  if (rows) later(save(page));
  return dated(page.text, page.fetchedAt);
}

/** Deletes the copies too old to be used. The hourly watch runs it. */
export async function deleteOldPages(): Promise<void> {
  await query(
    `delete from page_copies
     where fetched_at < now() - make_interval(secs => $1)`,
    [keptFor],
  );
}

const PageReads = z.object({
  reads: z.number(),
  hits: z.number(),
  stale: z.number(),
  /** The median age in seconds of the copies used, or null when none was. */
  age: z.number().nullable(),
});

/** The last 24 hours' reads, for the Tickets page. */
export async function pageReads(): Promise<z.infer<typeof PageReads>> {
  const [row] = await query(
    `select count(*)::int as reads,
       (count(*) filter (where outcome = 'hit'))::int as hits,
       (count(*) filter (where outcome = 'stale'))::int as stale,
       percentile_cont(0.5) within group (order by age) as age
     from page_reads where created_at > now() - interval '1 day'`,
  );
  return PageReads.parse(row);
}
