import "server-only";

import { z } from "zod";

import { query, reasonOf } from "./db.ts";
import { utc } from "./tickets.ts";

// What WorkBot wrote in the ticketing system, one row per key in the
// `filings` table, so the same key never writes twice. GitHub's tools take no
// key of their own. The terminal chat runs this file in Node, so it imports
// by relative path.

/** A key: 1 to 64 letters, digits, dots, hyphens or underscores. */
export const Key = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, {
  error: "Use 1 to 64 letters, digits, dots, hyphens or underscores.",
});

/** The write a key stands for. A ticket and a comment may share a key. */
export type Write = {
  /** The repository, as "owner/name". */
  source: string;
  kind: "ticket" | "comment";
  key: string;
};

/** What a write left in the ticketing system: the ticket filed or commented on, and the link to it. */
export type Filing = { ticket: number; link: string };

/** What a key already wrote, or undefined. */
export async function filingOf({
  source,
  kind,
  key,
}: Write): Promise<Filing | undefined> {
  const [row] = await query<Filing>(
    `select ticket, link from filings
     where source = $1 and kind = $2 and key = $3 and link is not null`,
    [source, kind, key],
  );
  return row;
}

/** Whether a key was ever taken, so what it stands for may be on GitHub. */
export async function wasTried({ source, kind, key }: Write): Promise<boolean> {
  const rows = await query(
    "select from filings where source = $1 and kind = $2 and key = $3",
    [source, kind, key],
  );
  return rows.length > 0;
}

/** An earlier try whose end nobody knows. */
export type Earlier = {
  /** 5 minutes before it started, as an ISO string in UTC: GitHub's clock may differ from the database's. */
  since: string;
  /** The ticket a comment was going on. */
  ticket: number | null;
};

/** Another call has the key, so this one sent nothing. */
class KeyInUseError extends Error {
  constructor(key: string) {
    super(
      `The key ${key} is being used right now. Nothing new was sent. Try again in 5 minutes.`,
    );
  }
}

/**
 * Writes once per key, and answers what the key wrote, now or before.
 *
 * The key is taken before `send`. When `send` fails, GitHub may have done the
 * work all the same, so the key is left as unknown, and the next call runs
 * `look` for what the earlier one wrote. It sends only when `look` finds
 * nothing. A call that never came back counts as unknown after 5 minutes,
 * longer than a request to GitHub may take. A look can take longer, or the
 * laptop can sleep during it, so it sends only if it still has the key then.
 */
export async function writeOnce(
  write: Write & { ticket?: number },
  {
    look,
    send,
  }: {
    look: (earlier: Earlier) => Promise<Filing | undefined>;
    send: () => Promise<Filing>;
  },
): Promise<{ filing: Filing; isNew: boolean }> {
  const { source, kind, key, ticket = null } = write;
  const id = [source, kind, key];
  const claimed = `returning ticket, claimed_at::text as claim,
    ${utc("created_at - interval '5 minutes'")} as since`;
  type Claim = Earlier & { claim: string };
  const [first] = await query<Claim>(
    `insert into filings (source, kind, key, ticket) values ($1, $2, $3, $4)
     on conflict do nothing ${claimed}`,
    [...id, ticket],
  );
  const [again] = first
    ? []
    : await query<Claim>(
        `update filings set claimed_at = now()
         where source = $1 and kind = $2 and key = $3 and link is null and (
           claimed_at is null or claimed_at < now() - interval '5 minutes'
         ) ${claimed}`,
        id,
      );
  let claim = (first ?? again)?.claim;
  if (!claim) {
    const filing = await filingOf(write);
    if (filing) return { filing, isNew: false };
    throw new KeyInUseError(key);
  }

  try {
    let filing = again && (await look(again));
    const isNew = !filing;
    if (!filing) {
      if (again) {
        // Takes 5 more minutes, if no other call took the key meanwhile. The
        // comment may be for another ticket now, where the next try must look.
        const [renewed] = await query<Claim>(
          `update filings set claimed_at = now(), ticket = $4
           where source = $1 and kind = $2 and key = $3
             and claimed_at = $5::timestamptz ${claimed}`,
          [...id, ticket, claim],
        );
        if (!renewed) throw new KeyInUseError(key);
        claim = renewed.claim;
      }
      filing = await send();
    }
    await query(
      `update filings set ticket = $4, link = $5
       where source = $1 and kind = $2 and key = $3`,
      [...id, filing.ticket, filing.link],
    );
    return { filing, isNew };
  } catch (error) {
    if (error instanceof KeyInUseError) throw error;
    // If this fails too, the key is unknown after the 5 minutes.
    await query(
      `update filings set claimed_at = null
       where source = $1 and kind = $2 and key = $3 and link is null
         and claimed_at = $4::timestamptz`,
      [...id, claim],
    ).catch(() => {});
    throw new Error(
      `${reasonOf(error)}\nWorkBot can't tell whether it was sent. Trying again with the key ${key} is safe: WorkBot first looks for it in the ticketing system.`,
      { cause: error },
    );
  }
}
