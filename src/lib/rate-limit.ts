import "server-only";

import { query } from "@/lib/db";

/** How many attempts one person gets in each window of `windowSeconds`. */
export type RateLimit = {
  /** What is counted; each limit keeps its own counts. */
  name: string;
  limit: number;
  windowSeconds: number;
};

/** New requests, from the form and the API together. */
export const requestCreationLimit: RateLimit = {
  name: "requests",
  limit: 10,
  windowSeconds: 10 * 60,
};

/** Chat replies, each of which costs money. */
export const chatReplyLimit: RateLimit = {
  name: "chat",
  limit: 30,
  windowSeconds: 10 * 60,
};

/** Generated interfaces, each a model call that costs money. */
export const generateLimit: RateLimit = {
  name: "generate",
  limit: 20,
  windowSeconds: 10 * 60,
};

export type RateLimitResult = {
  allowed: boolean;
  /** Seconds until the current window ends and the count starts again. */
  retryAfter: number;
};

/**
 * Counts one attempt by `who` against `limit` and says whether it's allowed.
 *
 * Windows are fixed, aligned to the database clock, and counted in Postgres,
 * so every function instance shares one count. The insert-or-increment is a
 * single statement, so two attempts at the same moment can't both read the
 * same count. Refused attempts count too, so a script that keeps trying stays
 * refused until the window ends. The same statement drops this person's rows
 * from earlier windows, so the table holds at most one row per person and
 * limit. Throws when the database doesn't answer.
 */
export async function takeRateLimit(
  limit: RateLimit,
  who: string,
): Promise<RateLimitResult> {
  const key = `${limit.name}:${who.toLowerCase()}`;
  const [row] = await query<{ count: number; retryAfter: number }>(
    `with current_window as (
       select to_timestamp(
         floor(extract(epoch from now()) / $2::integer) * $2::integer
       ) as start
     ),
     pruned as (
       delete from rate_limits
       where key = $1 and window_start < (select start from current_window)
     )
     insert into rate_limits (key, window_start, count)
     values ($1, (select start from current_window), 1)
     on conflict (key, window_start)
       do update set count = rate_limits.count + 1
     returning count::integer as count,
       greatest(1, ceil(
         extract(epoch from window_start) + $2::integer - extract(epoch from now())
       ))::integer as "retryAfter"`,
    [key, limit.windowSeconds],
  );
  return { allowed: row.count <= limit.limit, retryAfter: row.retryAfter };
}

/** "N minutes" (at least 1) for a wait of `seconds`, for people to read. */
export function minutesToWait(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}
