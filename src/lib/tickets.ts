import "server-only";

import { z } from "zod";

import { config } from "./config.ts";
import { customer } from "./customer.ts";
import { likePatterns, query, stripRefused } from "./db.ts";
import { withGitHub } from "./github.ts";
import type { Connection } from "./mcp.ts";

// Every ticket in one shape, in the `shared_tickets` table: the customer's
// GitHub issues, which a pull here copies, and WorkBot's own requests, which a
// trigger in src/lib/schema.ts keeps in step. A pull deletes nothing, so an
// issue deleted on GitHub stays in the copy. The terminal chat runs this file
// in Node, so it imports by relative path.

/** A ticket, whichever source it's from. */
export const Ticket = z.object({
  /** `github#<number>`, or `workbot#` and the request's id. */
  id: z.string(),
  source: z.enum(["github", "workbot"]),
  title: z.string(),
  state: z.enum(["open", "closed"]),
  assignee: z.string().nullable(),
  labels: z.array(z.string()),
  /** The team it's for: a request's own, and none yet for a GitHub issue. */
  team: z.string().nullable(),
  link: z.string(),
  /** When it last changed at its source, as an ISO string in UTC. */
  updatedAt: z.string(),
});
export type Ticket = z.infer<typeof Ticket>;

type Call = Connection["call"];

const Person = z.looseObject({ login: z.string().min(1) });

/**
 * An issue as GitHub gives it: `list_issues` writes the state in capitals and
 * labels and assignees as names, and leaves out what is empty; a webhook
 * writes them in lower case and as objects. The fields a ticket doesn't use
 * stay, for its original record.
 */
const Issue = z.looseObject({
  number: z.int().positive(),
  title: z.string().min(1),
  body: z.string().nullish(),
  state: z.enum(["OPEN", "CLOSED", "open", "closed"]),
  user: Person.nullish(),
  assignees: z.array(z.union([z.string(), Person])).nullish(),
  labels: z
    .array(z.union([z.string(), z.looseObject({ name: z.string() })]))
    .nullish(),
  updated_at: z.iso.datetime(),
});

/** What GitHub's `list_issues` answers. */
const Page = z.object({
  issues: z.array(z.unknown()),
  pageInfo: z.discriminatedUnion("hasNextPage", [
    z.object({ hasNextPage: z.literal(true), endCursor: z.string().min(1) }),
    z.object({ hasNextPage: z.literal(false) }),
  ]),
});

/**
 * The ticket an issue of `repository` is, listed or from a webhook, with the
 * issue itself as `original` and its author and assignees as `people`. Throws
 * when the issue lacks a field a ticket needs.
 */
export function ticketOf(issue: unknown, repository: string) {
  const original = Issue.parse(issue);
  const { number, user, assignees } = original;
  const assigned = (assignees ?? []).map((person) =>
    typeof person === "string" ? { login: person } : person,
  );
  return {
    id: `github#${number}`,
    number,
    title: original.title,
    body: original.body ?? "",
    state: original.state.toLowerCase(),
    assignee: assigned[0]?.login ?? null,
    labels: (original.labels ?? []).map((label) =>
      typeof label === "string" ? label : label.name,
    ),
    link: `https://github.com/${repository}/issues/${number}`,
    updatedAt: original.updated_at,
    original,
    people: user ? [user, ...assigned] : assigned,
  };
}
type GitHubTicket = ReturnType<typeof ticketOf>;

/** The GitHub repository whose issues are tickets, or undefined when no ticketing system is connected. */
export function ticketSource(): string | undefined {
  return config.githubMcpToken ? customer.ticketRepository : undefined;
}

/**
 * The repository's issues as tickets, a page at a time, the oldest change
 * first: those changed at `since` or later, or all of them. Throws when an
 * answer doesn't have the fields a ticket needs.
 */
export async function* issuePages(
  call: Call,
  repository: string,
  since?: string,
): AsyncGenerator<GitHubTicket[]> {
  const [owner, repo] = repository.split("/");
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
    yield issues.map((issue) => ticketOf(issue, repository));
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
 * Saves GitHub tickets, and their people as contacts. A version older than the
 * saved one is dropped, and one that says the same changes nothing. Two edits
 * in one second share a date, so the one saved last wins. The team and the
 * rules' changes aren't GitHub's, so they stay as they are.
 */
export async function saveTickets(tickets: GitHubTicket[]): Promise<void> {
  const people = tickets.flatMap((ticket) => ticket.people);
  await query(
    `with people as (
       insert into contacts (id, source, name, original)
       select distinct on (lower(login))
         'github#' || lower(login), 'github', login, person
       from jsonb_array_elements($2::text::jsonb) as person,
         lateral (select person->>'login' as login) as named
       on conflict (id) do nothing
     )
     insert into shared_tickets as saved
       (id, source, title, body, state, assignee, labels, link, updated_at, original)
     select id, 'github', title, body, state, assignee, labels, link, "updatedAt", original
     from jsonb_to_recordset($1::text::jsonb) as page (
       id text, title text, body text, state text, assignee text,
       labels jsonb, link text, "updatedAt" timestamptz, original jsonb
     )
     on conflict (id) do update set
       title = excluded.title, body = excluded.body, state = excluded.state,
       assignee = excluded.assignee, labels = excluded.labels,
       link = excluded.link, updated_at = excluded.updated_at,
       original = excluded.original
     where saved.updated_at <= excluded.updated_at and (
       saved.original is null or
       (saved.title, saved.body, saved.state, saved.assignee, saved.labels,
         saved.link, saved.updated_at)
       is distinct from
       (excluded.title, excluded.body, excluded.state, excluded.assignee,
         excluded.labels, excluded.link, excluded.updated_at)
     )`,
    [tickets, people].map((rows) => JSON.stringify(stripRefused(rows))),
  );
}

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
 *
 * Tickets with no original record don't count as copied: they are from before
 * it was kept, so the first pull after that reads everything again.
 */
export async function pullTickets(
  call: Call,
  repository: string,
): Promise<number> {
  const [newest] = await query<{ since: string | null }>(
    `select ${utc("max(updated_at) - interval '5 minutes'")} as since
     from shared_tickets where source = 'github' and original is not null`,
  );
  let count = 0;
  for await (const page of issuePages(
    call,
    repository,
    newest.since ?? undefined,
  )) {
    await saveTickets(page);
    count += page.length;
  }
  await query(
    `insert into syncs (source, pulled_at) values ($1, now())
     on conflict (source) do update set pulled_at = excluded.pulled_at`,
    [repository],
  );
  return count;
}

/** Pulls the connected ticketing system's changes. Does nothing, and answers null, without one. */
export async function syncTickets(): Promise<number | null> {
  const source = ticketSource();
  if (!source) return null;
  return withGitHub(({ call }) => pullTickets(call, source));
}

const columns = `id, source, title, state, assignee, labels, team, link,
  ${utc("updated_at")} as "updatedAt"`;

/** GitHub's 100 most recently changed tickets, newest first. */
export async function listTickets(): Promise<Ticket[]> {
  const rows = await query(
    `select ${columns} from shared_tickets where source = 'github'
     order by updated_at desc, split_part(id, '#', 2)::int desc limit 100`,
  );
  return z.array(Ticket).parse(rows);
}

/**
 * The 20 most recently changed tickets, from every source, that have every one
 * of the words in the title or the body, whatever the letter case. No words
 * find nothing.
 */
export async function findTickets(words: string): Promise<Ticket[]> {
  const patterns = likePatterns(words);
  if (patterns.length === 0) return [];
  const rows = await query(
    `select ${columns} from shared_tickets
     where not exists (
       select from jsonb_array_elements_text($1::text::jsonb) as pattern
       where title not ilike pattern and body not ilike pattern
     )
     order by updated_at desc, id desc limit 20`,
    [JSON.stringify(patterns)],
  );
  return z.array(Ticket).parse(rows);
}

/** When the repository's last complete pull finished, as an ISO string in UTC, or null before the first. */
export async function lastSync(repository: string): Promise<string | null> {
  const [row] = await query<{ pulledAt: string }>(
    `select ${utc("pulled_at")} as "pulledAt" from syncs where source = $1`,
    [repository],
  );
  return row?.pulledAt ?? null;
}
