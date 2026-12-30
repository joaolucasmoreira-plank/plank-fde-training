import "server-only";

import { z } from "zod";

import { query } from "@/lib/db";

import { teams } from "../customer";
import { priorities, statuses } from "./model";
import { workRequestSchema } from "./schemas";

/** One of the latest requests: everything but its details, which can be long. */
const latestSchema = workRequestSchema.omit({ details: true });

/** How many of the latest requests the summary holds. */
export const latestCount = 10;

// One row per grouping set: the total, then one per status, team and priority.
const countRow = z.object({
  kind: z.enum(["total", "status", "team", "priority"]),
  key: z.string().nullable(),
  n: z.number().int(),
  open: z.number().int(),
});

const summaryRow = z.object({
  counts: z.array(countRow),
  latest: z.array(latestSchema),
});

/** What every request adds up to, and the latest few, for the model to show. */
export type RequestSummary = {
  total: number;
  byStatus: Record<(typeof statuses)[number], number>;
  byTeam: Record<string, number>;
  byPriority: Record<(typeof priorities)[number], number>;
  /** Like `byTeam` and `byPriority`, but only requests whose status is `open`. */
  openByTeam: Record<string, number>;
  openByPriority: Record<(typeof priorities)[number], number>;
  latest: z.infer<typeof latestSchema>[];
};

function zeros<const Key extends string>(
  keys: readonly Key[],
): Record<Key, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<Key, number>;
}

/**
 * Counts every request in total, by status, by team and by priority, and the
 * open ones by team and by priority, with
 * one grouped query, and reads the latest 10 in the same statement. A status,
 * team or priority with no requests counts 0.
 */
export async function requestSummary(): Promise<RequestSummary> {
  const [row] = await query(
    `with latest as (
       select id, title, team, priority, status, created_at, seq
       from requests
       order by created_at desc, seq desc
       limit ${latestCount}
     )
     select
       (select json_agg(counts) from (
          select
            case
              when grouping(status) = 0 then 'status'
              when grouping(team) = 0 then 'team'
              when grouping(priority) = 0 then 'priority'
              else 'total'
            end as kind,
            coalesce(status, team, priority) as key,
            count(*)::int as n,
            (count(*) filter (where status = 'open'))::int as open
          from requests
          group by grouping sets ((), (status), (team), (priority))
        ) as counts) as counts,
       coalesce((select json_agg(json_build_object(
          'id', id, 'title', title, 'team', team, 'priority', priority,
          'status', status,
          'createdAt', to_char(created_at at time zone 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
          order by created_at desc, seq desc)
        from latest), '[]'::json) as latest`,
  );
  const { counts, latest } = summaryRow.parse(row);

  const summary: RequestSummary = {
    total: 0,
    byStatus: zeros(statuses),
    byTeam: zeros(teams),
    byPriority: zeros(priorities),
    openByTeam: zeros(teams),
    openByPriority: zeros(priorities),
    latest,
  };
  for (const { kind, key, n, open } of counts) {
    if (kind === "total") summary.total = n;
    else if (kind === "status")
      summary.byStatus[z.enum(statuses).parse(key)] = n;
    else if (kind === "team") {
      const team = z.enum(teams).parse(key);
      summary.byTeam[team] = n;
      summary.openByTeam[team] = open;
    } else {
      const priority = z.enum(priorities).parse(key);
      summary.byPriority[priority] = n;
      summary.openByPriority[priority] = open;
    }
  }
  return summary;
}
