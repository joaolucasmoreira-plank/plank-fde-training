import "server-only";

import { z } from "zod";

import { config } from "./config.ts";
import { customer } from "./customer.ts";
import { query, stripRefused } from "./db.ts";
import { withGitHub } from "./github.ts";
import type { Connection } from "./mcp.ts";

// Our copy of the customer's tickets, which are issues in a GitHub
// repository, the `source`. A pull reads what changed there into Postgres.
// It deletes nothing, so an issue deleted on GitHub stays in the copy. The
// terminal chat runs this file in Node, so it imports by relative path.

/** A ticket, as the copy holds it. */
export const Ticket = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string(),
  state: z.enum(["open", "closed"]),
  assignee: z.string().nullable(),
  labels: z.array(z.string()),
  link: z.string(),
  /** When it last changed on GitHub, as an ISO string in UTC. */
  updatedAt: z.string(),
});
export type Ticket = z.infer<typeof Ticket>;

type Call = Connection["call"];

/** What GitHub's `list_issues` answers. It leaves out a list or a text that is empty. */
const Page = z.object({
  issues: z.array(
    z.object({
      number: z.int().positive(),
      title: z.string().min(1),
      body: z.string().nullish(),
      state: z.enum(["OPEN", "CLOSED"]),
      assignees: z.array(z.string()).nullish(),
      labels: z.array(z.string()).nullish(),
      updated_at: z.iso.datetime(),
    }),
  ),
  pageInfo: z.discriminatedUnion("hasNextPage", [
    z.object({ hasNextPage: z.literal(true), endCursor: z.string().min(1) }),
    z.object({ hasNextPage: z.literal(false) }),
  ]),
});

/** The repository the tickets come from, or undefined when no ticketing system is connected. */
export function ticketSource(): string | undefined {
  return config.githubMcpToken ? customer.ticketRepository : undefined;
}

/**
 * The source's tickets, a page at a time, the oldest change first: those
 * changed at `since` or later, or all of them. Throws when an answer doesn't
 * have the fields a ticket needs.
 */
export async function* issuePages(
  call: Call,
  source: string,
  since?: string,
): AsyncGenerator<Ticket[]> {
  const [owner, repo] = source.split("/");
  let after: string | undefined;
  do {
    const answer = await call("list_issues", {
      owner,
      repo,
      orderBy: "UPDATED_AT",
      direction: "ASC",
      perPage: 100,
      ...(since && { since }),
      ...(after && { after }),
    });
    const { issues, pageInfo } = Page.parse(JSON.parse(answer));
    yield issues.map((issue) => ({
      number: issue.number,
      title: issue.title,
      body: issue.body ?? "",
      state: issue.state === "OPEN" ? "open" : "closed",
      assignee: issue.assignees?.[0] ?? null,
      labels: issue.labels ?? [],
      link: `https://github.com/${source}/issues/${issue.number}`,
      updatedAt: issue.updated_at,
    }));
    const next = pageInfo.hasNextPage ? pageInfo.endCursor : undefined;
    if (next && next === after) {
      throw new Error("GitHub gave the same page's cursor twice.");
    }
    after = next;
  } while (after);
}

/** SQL that formats a time as an ISO string in UTC. */
export const utc = (column: string) =>
  `to_char((${column}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/**
 * Pulls what changed since 5 minutes before the newest change in the copy, or
 * everything the first time, and answers how many tickets GitHub gave. Each
 * page is saved as it arrives. The oldest change comes first, so after a pull
 * that stops partway, the next one starts from the last change saved and
 * misses nothing. Only a pull that reaches the end is recorded.
 *
 * The 5 minutes are for a ticket edited twice in one second while a pull runs:
 * GitHub's dates stop at the second, so the copy can keep the first edit under
 * the second one's date. The next pull reads it again.
 */
export async function pullTickets(call: Call, source: string): Promise<number> {
  const [newest] = await query<{ since: string | null }>(
    `select ${utc("max(updated_at) - interval '5 minutes'")} as since from tickets where source = $1`,
    [source],
  );
  let count = 0;
  for await (const page of issuePages(
    call,
    source,
    newest.since ?? undefined,
  )) {
    // Another pull may have saved a newer version of a ticket meanwhile.
    await query(
      `insert into tickets
         (source, number, title, body, state, assignee, labels, link, updated_at)
       select $1, number, title, body, state, assignee, labels, link, "updatedAt"
       from jsonb_to_recordset($2::text::jsonb) as page (
         number integer, title text, body text, state text, assignee text,
         labels jsonb, link text, "updatedAt" timestamptz
       )
       on conflict (source, number) do update set
         title = excluded.title, body = excluded.body, state = excluded.state,
         assignee = excluded.assignee, labels = excluded.labels,
         link = excluded.link, updated_at = excluded.updated_at
       where tickets.updated_at <= excluded.updated_at`,
      [source, JSON.stringify(stripRefused(page))],
    );
    count += page.length;
  }
  await query(
    `insert into syncs (source, pulled_at) values ($1, now())
     on conflict (source) do update set pulled_at = excluded.pulled_at`,
    [source],
  );
  return count;
}

/** Pulls the connected ticketing system's changes. Does nothing, and answers null, without one. */
export async function syncTickets(): Promise<number | null> {
  const source = ticketSource();
  if (!source) return null;
  return withGitHub(({ call }) => pullTickets(call, source));
}

const columns = `number, title, state, assignee, labels, link,
  ${utc("updated_at")} as "updatedAt"`;

const ListedTicket = Ticket.omit({ body: true });

/** The source's 100 most recently changed tickets, newest first, without their bodies. */
export async function listTickets(
  source: string,
): Promise<z.infer<typeof ListedTicket>[]> {
  const rows = await query(
    `select ${columns} from tickets where source = $1
     order by updated_at desc, number desc limit 100`,
    [source],
  );
  return z.array(ListedTicket).parse(rows);
}

/**
 * The source's 20 most recently changed tickets that have every one of the
 * words in the title or the body, whatever the letter case. No words find
 * nothing.
 */
export async function findTickets(
  source: string,
  words: string,
): Promise<Ticket[]> {
  const patterns = stripRefused(words)
    .split(/\s+/)
    .filter(Boolean)
    // `%`, `_` and `\` mean something to ilike, so they're escaped.
    .map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`);
  if (patterns.length === 0) return [];
  const rows = await query(
    `select ${columns}, body from tickets
     where source = $1
       and not exists (
         select from jsonb_array_elements_text($2::text::jsonb) as pattern
         where title not ilike pattern and body not ilike pattern
       )
     order by updated_at desc, number desc limit 20`,
    [source, JSON.stringify(patterns)],
  );
  return z.array(Ticket).parse(rows);
}

/** When the source's last complete pull finished, as an ISO string in UTC, or null before the first. */
export async function lastSync(source: string): Promise<string | null> {
  const [row] = await query<{ pulledAt: string }>(
    `select ${utc("pulled_at")} as "pulledAt" from syncs where source = $1`,
    [source],
  );
  return row?.pulledAt ?? null;
}
