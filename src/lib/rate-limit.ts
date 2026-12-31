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

/** Chat replies and voice turns together, each of which costs money. */
export const chatReplyLimit: RateLimit = {
  name: "chat",
  limit: 20,
  windowSeconds: 5 * 60,
};

/** Generated interfaces, each a model call that costs money. */
export const generateLimit: RateLimit = {
  name: "generate",
  limit: 20,
  windowSeconds: 10 * 60,
};

/** Investigations of a request, each of which can cost up to $0.50. */
export const investigationLimit: RateLimit = {
  name: "investigate",
  limit: 5,
  windowSeconds: 10 * 60,
};

/** Recordings read on a request's page, each up to 12 model calls. */
export const recordingLimit: RateLimit = {
  name: "recording",
  limit: 5,
  windowSeconds: 10 * 60,
};

/** Clips the voice line transcribes, each a call to Cohere: a call takes a few. */
export const transcriptionLimit: RateLimit = {
  name: "transcribe",
  limit: 30,
  windowSeconds: 10 * 60,
};

/** Records added to any of the entities in content/entities, by form and API together. */
export const entityLimit: RateLimit = {
  name: "entities",
  limit: 30,
  windowSeconds: 10 * 60,
};

/** Tickets and comments sent to GitHub from the admin assistant. */
export const ticketLimit: RateLimit = {
  name: "tickets",
  limit: 10,
  windowSeconds: 10 * 60,
};

/** Codes sent to one email at the first sign-in step. */
export const signInSendEmailLimit: RateLimit = {
  name: "signin-send-email",
  limit: 5,
  windowSeconds: 10 * 60,
};

/** Codes sent from one IP address at the first sign-in step. */
export const signInSendIpLimit: RateLimit = {
  name: "signin-send-ip",
  limit: 30,
  windowSeconds: 10 * 60,
};

/** Codes checked for one email at the second sign-in step. */
export const signInCheckEmailLimit: RateLimit = {
  name: "signin-check-email",
  limit: 10,
  windowSeconds: 10 * 60,
};

/** Codes checked from one IP address at the second sign-in step. */
export const signInCheckIpLimit: RateLimit = {
  name: "signin-check-ip",
  limit: 30,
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
     on conflict (tenant, key, window_start)
       do update set count = rate_limits.count + 1
     returning count::integer as count,
       greatest(1, ceil(
         extract(epoch from window_start) + $2::integer - extract(epoch from now())
       ))::integer as "retryAfter"`,
    [key, limit.windowSeconds],
  );
  return { allowed: row.count <= limit.limit, retryAfter: row.retryAfter };
}

/**
 * Deletes every sign-in count whose window has ended, whoever it belongs to,
 * so no email or IP address stays in the database for good. Counts still
 * running and those of other limits stay. Rows another attempt is already
 * deleting are skipped, so two attempts at once both work. Throws when the
 * database doesn't answer.
 */
export async function pruneSignInCounts(): Promise<void> {
  await query(
    `delete from rate_limits
     where ctid in (
       select ctid from rate_limits
       where starts_with(key, 'signin-')
         and window_start < to_timestamp(
           floor(extract(epoch from now()) / $1::integer) * $1::integer
         )
       for update skip locked
     )`,
    [signInSendEmailLimit.windowSeconds],
  );
}

export { minutesToWait } from "@/lib/wait";
