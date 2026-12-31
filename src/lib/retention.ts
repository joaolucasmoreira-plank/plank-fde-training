import "server-only";

import { settings } from "@/lib/customer";
import { query } from "@/lib/db";
import type { InboxStatus } from "@/lib/inbox-options";
import type { Settings } from "@/lib/settings";

// What the nightly job (src/inngest/delete-old-data.ts) deletes, and when.
// Each query sees only the rows of the customer this build serves.

const ended = [
  "stored",
  "rejected",
  "expired",
  "failed",
] as const satisfies InboxStatus[];

const olderThan = (table: string) =>
  `delete from ${table} where created_at < now() - make_interval(days => $1)`;

type Deletion = [text: string, params: unknown[]];

const deletions = {
  traces: ({ traceDays }) => [olderThan("traces"), [traceDays]],
  ticketLog: ({ logDays }) => [olderThan("ticket_log"), [logDays]],
  pageReads: ({ logDays }) => [olderThan("page_reads"), [logDays]],
  // The item stays, so the inbox still lists it. A filed document's fields are
  // on its request, so what the inbox holds of them goes once that is deleted.
  // `updated_at` stays too: it's when the run ended.
  uploads: ({ uploadDays }) => [
    `update inbox set file = null,
       data = case when request_id is not null then data end,
       confidence = case when request_id is not null then confidence end,
       review = case when request_id is not null then review end,
       error = case when request_id is not null then error end
     where status = any($2::text[])
       and updated_at < now() - make_interval(days => $1)
       and (file is not null or (request_id is null
         and num_nonnulls(data, confidence, review, error) > 0))`,
    [uploadDays, ended],
  ],
  // An hour is longer than any limit's window (src/lib/rate-limit.ts).
  usageCounts: () => [
    "delete from rate_limits where window_start < now() - interval '1 hour'",
    [],
  ],
  ticketDrafts: () => [olderThan("ticket_drafts"), [1]],
} satisfies Record<string, (kept: Settings["retention"]) => Deletion>;

export type OldData = keyof typeof deletions;
export const oldData = Object.keys(deletions) as OldData[];

/** Deletes one kind of data that has been kept for its time, and answers how many rows that was. */
export async function deleteOld(
  kind: OldData,
  kept: Settings["retention"] = settings.retention,
): Promise<number> {
  const [text, params] = deletions[kind](kept);
  const [{ count }] = await query<{ count: number }>(
    `with gone as (${text} returning 1) select count(*)::int as count from gone`,
    params,
  );
  return count;
}
