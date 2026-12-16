import "server-only";

import { connection } from "next/server";
import { z } from "zod";

import { query } from "@/lib/db";

/** One research report on a request, as the page shows it. */
export type Report = z.infer<typeof reportSchema>;

const findingSchema = z.object({ text: z.string(), source: z.string() });

const reportSchema = z.object({
  id: z.string(),
  requestId: z.string(),
  /** The report as Markdown, its findings and sources included. */
  report: z.string(),
  /** Each finding the specialists saved: its text and its source. */
  findings: z.array(findingSchema),
  /** What the investigation cost. */
  dollars: z.number(),
  /** When it was saved, as an ISO string in UTC. */
  createdAt: z.string(),
});

// As in src/lib/requests/store.ts, the time is formatted in SQL so it reads
// the same from every driver. Both drivers return jsonb already parsed.
const columns = `id, request_id as "requestId", report, findings, dollars,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt"`;

/** Saves a report on the request with this id and returns it. */
export async function saveReport(
  requestId: string,
  {
    report,
    findings,
    dollars,
  }: Pick<Report, "report" | "findings" | "dollars">,
): Promise<Report> {
  const [row] = await query(
    `insert into reports (request_id, report, findings, dollars)
     values ($1, $2, $3::jsonb, $4)
     returning ${columns}`,
    [requestId, report, JSON.stringify(findings), dollars],
  );
  return reportSchema.parse(row);
}

/**
 * The newest report on the request with this id, or undefined if it has none.
 * Waits for a request first, so a page never captures it at build time.
 */
export async function latestReport(
  requestId: string,
): Promise<Report | undefined> {
  await connection();
  if (!z.uuid().safeParse(requestId).success) return undefined;
  const [row] = await query(
    `select ${columns} from reports
     where request_id = $1
     order by created_at desc, seq desc
     limit 1`,
    [requestId],
  );
  return row && reportSchema.parse(row);
}
