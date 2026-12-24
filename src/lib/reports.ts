import "server-only";

import { connection } from "next/server";
import { z } from "zod";

import { query } from "@/lib/db";
import { listDocuments } from "@/lib/knowledge";
import type { WorkRequest } from "@/lib/requests/model";

/** One research report on a request, as the page shows it. */
export type Report = z.infer<typeof reportSchema>;

const findingSchema = z.object({ text: z.string(), source: z.string() });

const reportSchema = z.object({
  id: z.string(),
  requestId: z.string(),
  /** The request's title and details as they were investigated. */
  question: z.string(),
  /** The report as Markdown, its findings and sources included. */
  report: z.string(),
  /** Each finding the investigation saved: its text and its source. */
  findings: z.array(findingSchema),
  /** What the investigation cost. */
  dollars: z.number(),
  /** When it was saved, as an ISO string in UTC. */
  createdAt: z.string(),
});

// As in src/lib/requests/store.ts, the time is formatted in SQL so it reads
// the same from every driver. Both drivers return jsonb already parsed.
const columns = `id, request_id as "requestId", question, report, findings, dollars,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt"`;

/**
 * A report's Markdown with each document it cites, by path or slug, as a link
 * to the document's page, named by its title. Only citations change: what is
 * in brackets, and the lines of the sources list.
 */
export function linkDocuments(report: string): string {
  const documents = listDocuments();
  const linked = (cited: string) =>
    cited.replace(
      // A path or slug, with its section's anchor if any, then the title and
      // the bracket that opens "(owner, updated date)" where the lists give them.
      /(?<=[[\s,;])([a-z][\w/-]*)(?:#[\w-]+)?(?:: ([^()]+)(?= \())?/g,
      (whole, name: string, title?: string) => {
        const document = documents.find(
          ({ path, slug }) => name === path || name === slug,
        );
        return document === undefined
          ? whole
          : `[${title ?? document.title}](/knowledge/${document.path})`;
      },
    );
  return report
    .replace(/\[[^[\]]+\](?!\()/g, linked)
    .replace(/^- \S+: .+ \(.+, updated [\d-]+\)$/gm, linked);
}

/** What is investigated about a request: its title, then its details. */
export function investigationQuestion({
  title,
  details,
}: Pick<WorkRequest, "title" | "details">): string {
  return `${title}\n\n${details}`;
}

/**
 * Whether a report was written about the request as it reads now, not
 * before its title or details were edited.
 */
export function reportIsCurrent(
  report: Pick<Report, "question">,
  request: Pick<WorkRequest, "title" | "details">,
): boolean {
  return report.question === investigationQuestion(request);
}

/** Saves a report on the request with this id and returns it. */
export async function saveReport(
  requestId: string,
  {
    question,
    report,
    findings,
    dollars,
  }: Pick<Report, "question" | "report" | "findings" | "dollars">,
): Promise<Report> {
  // The findings go as text and Postgres parses them: postgres.js would
  // JSON-encode a string bound to jsonb a second time, saving one JSON string.
  const [row] = await query(
    `insert into reports (request_id, question, report, findings, dollars)
     values ($1, $2, $3, $4::text::jsonb, $5)
     returning ${columns}`,
    [requestId, question, report, JSON.stringify(findings), dollars],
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
