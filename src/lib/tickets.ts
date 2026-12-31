import "server-only";

import { z } from "zod";

import { config } from "./config.ts";
import { customer } from "./customer.ts";
import { likePatterns, query, stripRefused } from "./db.ts";
import { copyContacts } from "./document-contacts.ts";
import { withGitHub } from "./github.ts";
import type { Connection } from "./mcp.ts";
import { Change, cleanContact, teamOf } from "./rules.ts";

// Every ticket in one shape, in the `shared_tickets` table: the customer's
// GitHub issues, which a pull here copies, and WorkBot's own requests, which a
// trigger in src/lib/schema.ts keeps in step. GitHub's reach the copy 3 ways: a
// webhook within seconds, a pull every hour, and a reconciliation every night,
// which reads every issue. The terminal chat runs this file in Node, so it
// imports by relative path.

/** A ticket, whichever source it's from. */
export const Ticket = z.object({
  /** `github#<number>`, or `workbot#` and the request's id. */
  id: z.string(),
  source: z.enum(["github", "workbot"]),
  title: z.string(),
  state: z.enum(["open", "closed"]),
  assignee: z.string().nullable(),
  labels: z.array(z.string()),
  /** The team it's for: a request's own, or the one a rule gives a GitHub issue. */
  team: z.string().nullable(),
  /** What the rules changed. */
  changes: z.array(Change),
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
export const Issue = z.looseObject({
  number: z.int().positive(),
  // GitHub's MCP server gives an empty title for one that is only a tag.
  title: z.string(),
  body: z.string().nullish(),
  state: z.enum(["OPEN", "CLOSED", "open", "closed"]),
  user: Person.nullish(),
  assignees: z.array(z.union([z.string(), Person])).nullish(),
  labels: z
    .array(z.union([z.string(), z.looseObject({ name: z.string() })]))
    .nullish(),
  updated_at: z.iso.datetime(),
});

/** The characters GitHub's MCP server takes out of a title and a body, since nobody can see them. */
const invisible =
  /[\u00AD\u061C\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0001}\u{E0020}-\u{E007F}]/gu;
const entities: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
};

/**
 * A title as a reader sees it. GitHub's MCP server drops the tags in a title
 * and escapes its other angle brackets; a webhook gives it as it was typed.
 * Without this, the 2 would take turns replacing each other.
 */
const plainTitle = (title: string) =>
  title
    .replace(invisible, "")
    .replace(/<(script|style)\b.*?<\/\1>/gi, "")
    .replace(/<[a-z/!?][^>]*(>|$)/gi, "")
    .replace(/&(?:lt|gt|amp|quot|#39);/g, (entity) => entities[entity]);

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
 * issue itself as `original`, its author and assignees as `people`, and the team
 * the rules give it. Throws when the issue lacks a field a ticket needs.
 */
export function ticketOf(issue: unknown, repository: string) {
  const original = Issue.parse(issue);
  const { number, user, assignees } = original;
  const assigned = (assignees ?? []).map((person) =>
    typeof person === "string" ? { login: person } : person,
  );
  const title = plainTitle(original.title).trim() || "Untitled";
  const labels = (original.labels ?? []).map((label) =>
    typeof label === "string" ? label : label.name,
  );
  return {
    id: `github#${number}`,
    number,
    title,
    body: (original.body ?? "").replace(invisible, ""),
    state: original.state.toLowerCase(),
    assignee: assigned[0]?.login ?? null,
    labels,
    ...teamOf({ title, labels }),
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
 * first: those changed at `since` or later, or all of them, open and closed
 * unless `state` picks one. Throws when an answer doesn't have the fields a
 * ticket needs.
 */
export async function* issuePages(
  call: Call,
  repository: string,
  { since, state }: { since?: string; state?: "OPEN" | "CLOSED" } = {},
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
      ...(state && { state }),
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

/** How a change on GitHub reaches the copy. */
type Via = "webhook" | "pull" | "reconciliation";

/**
 * Saves GitHub tickets, and their people as contacts. A version older than the
 * saved one is dropped, and one that says the same changes nothing. Two edits
 * in one second share a date, so the one saved last wins.
 *
 * With `arrival`, each ticket that is new to the copy, or says something new,
 * is logged with its lag. A comment only moves the date, and an edited rule only
 * the team, so neither is. A change
 * from before `missedBefore` is logged as missed.
 */
export async function saveTickets(
  tickets: GitHubTicket[],
  arrival?: { via: Via; missedBefore?: string },
): Promise<void> {
  const people = tickets.flatMap((ticket) => ticket.people);
  await query(
    `with people as (
       insert into contacts (id, source, name, original)
       select distinct on (lower(login))
         'github#' || lower(login), 'github', login, person
       from jsonb_array_elements($2::text::jsonb) as person,
         lateral (select person->>'login' as login) as named
       on conflict (tenant, id) do nothing
     ), saved as (
       insert into shared_tickets as saved
         (id, source, title, body, state, assignee, labels, team, changes, link, updated_at, original)
       select id, 'github', title, body, state, assignee, labels, team, changes, link, "updatedAt", original
       from jsonb_to_recordset($1::text::jsonb) as page (
         id text, title text, body text, state text, assignee text,
         labels jsonb, team text, changes jsonb, link text, "updatedAt" timestamptz, original jsonb
       )
       on conflict (tenant, id) do update set
         title = excluded.title, body = excluded.body, state = excluded.state,
         assignee = excluded.assignee, labels = excluded.labels,
         team = excluded.team, changes = excluded.changes,
         link = excluded.link, updated_at = excluded.updated_at,
         original = excluded.original
       where saved.updated_at <= excluded.updated_at and (
         saved.original is null or
         (saved.title, saved.body, saved.state, saved.assignee, saved.labels,
           saved.team, saved.changes, saved.link, saved.updated_at)
         is distinct from
         (excluded.title, excluded.body, excluded.state, excluded.assignee,
           excluded.labels, excluded.team, excluded.changes, excluded.link,
           excluded.updated_at)
       )
       returning saved.*
     )
     insert into ticket_log (ticket, via, event, lag)
     select saved.id, $3::text,
       case when saved.updated_at < $4::timestamptz then 'missed' else 'saved' end,
       greatest(0, floor(extract(epoch from clock_timestamp() - saved.updated_at)))
     from saved
     -- The row as it was before this statement.
     left join shared_tickets as old on old.id = saved.id
     where $3::text is not null
       and (old.title, old.body, old.state, old.assignee, old.labels)
         is distinct from
         (saved.title, saved.body, saved.state, saved.assignee, saved.labels)`,
    [
      ...[tickets, people].map((rows) => JSON.stringify(stripRefused(rows))),
      arrival?.via ?? null,
      arrival?.missedBefore ?? null,
    ],
  );
}

/**
 * When the last complete pull of the repository started, less 5 minutes, or
 * null when the copy is still being filled. The 5 minutes cover a clock that
 * differs from GitHub's, and a ticket edited twice in one second while a pull
 * ran: GitHub's dates stop at the second, so the copy can hold the first edit
 * under the second one's date.
 */
async function pulledSince(repository: string): Promise<string | null> {
  const [row] = await query<{ since: string }>(
    `select ${utc("pulled_at - interval '5 minutes'")} as since
     from syncs where source = $1
       and exists (select from shared_tickets where source = 'github')`,
    [repository],
  );
  return row?.since ?? null;
}

/**
 * SQL that records a read that reached the end, of the repository in $1, by the
 * time in $2, when it started: what changed later may not be in it.
 */
const recordPull = (reconciledAt: "now()" | "null") => `
  insert into syncs (source, pulled_at, reconciled_at)
  values ($1, $2::timestamptz, ${reconciledAt})
  on conflict (tenant, source) do update set
    pulled_at = greatest(syncs.pulled_at, excluded.pulled_at),
    reconciled_at = coalesce(excluded.reconciled_at, syncs.reconciled_at)`;

/**
 * Pulls what changed since the last complete pull, or everything the first
 * time, and answers how many tickets GitHub gave. It doesn't start from the
 * newest change in the copy: the webhook may have brought that one and missed
 * an older one. Each page is saved as it arrives, and only a pull that reaches
 * the end is recorded, so the one after a failure misses nothing.
 */
export async function pullTickets(
  call: Call,
  repository: string,
): Promise<number> {
  const startedAt = new Date().toISOString();
  const since = await pulledSince(repository);
  let count = 0;
  for await (const page of issuePages(call, repository, {
    since: since ?? undefined,
  })) {
    await saveTickets(page, since ? { via: "pull" } : undefined);
    count += page.length;
  }
  await query(recordPull("null"), [repository, startedAt]);
  return count;
}

/**
 * Reads every issue, saves what the copy missed, drops the tickets GitHub no
 * longer has, and answers how many it read and dropped. It reads the open
 * issues, the closed ones, then what changed since it started, so an issue
 * that is created, closed or reopened meanwhile is in one of the 3. Nothing is
 * dropped until all 3 are read.
 */
export async function reconcileTickets(
  call: Call,
  repository: string,
): Promise<{ read: number; gone: number }> {
  const startedAt = new Date().toISOString();
  const since = await pulledSince(repository);
  const copied = await query<{ id: string; version: string }>(
    `select id, updated_at::text as version from shared_tickets
     where source = 'github'`,
  );

  const read = new Set<string>();
  for (const part of [
    { state: "OPEN" },
    { state: "CLOSED" },
    { since: before(startedAt, 5) },
  ] as const) {
    for await (const page of issuePages(call, repository, part)) {
      await saveTickets(
        page,
        since ? { via: "reconciliation", missedBefore: startedAt } : undefined,
      );
      for (const { id } of page) read.add(id);
    }
  }
  if (read.size === 0 && copied.length > 0) {
    throw new Error(
      "GitHub listed no issues, but the copy has some, so none was dropped.",
    );
  }

  const gone = await query(
    // One saved again since the start, such as by the webhook, stays. One
    // statement, so a failure drops nothing.
    `with done as (${recordPull("now()")}
     ), gone as (
       delete from shared_tickets
       using jsonb_to_recordset($3::text::jsonb) as unread (id text, version timestamptz)
       where shared_tickets.id = unread.id and updated_at = version
       returning shared_tickets.id
     )
     insert into ticket_log (ticket, via, event)
     select id, 'reconciliation', 'gone' from gone returning ticket`,
    [
      repository,
      startedAt,
      JSON.stringify(copied.filter(({ id }) => !read.has(id))),
    ],
  );
  return { read: read.size, gone: gone.length };
}

/** The time some minutes before another, as an ISO string. */
const before = (time: string, minutes: number) =>
  new Date(Date.parse(time) - minutes * 60_000).toISOString();

/** Pulls the connected ticketing system's changes. Does nothing, and answers null, without one. */
export async function syncTickets(): Promise<number | null> {
  const source = ticketSource();
  if (!source) return null;
  return withGitHub(({ call }) => pullTickets(call, source));
}

/** Reconciles the copy with the connected ticketing system. Does nothing, and answers null, without one. */
export async function reconcile(): Promise<{
  read: number;
  gone: number;
} | null> {
  const source = ticketSource();
  if (!source) return null;
  return withGitHub(({ call }) => reconcileTickets(call, source));
}

/** Has the trigger write again the ticket of each request whose ticket is missing or out of step. */
export async function mapRequests(): Promise<void> {
  await query(
    `update requests set title = title where not exists (
       select from shared_tickets
       where shared_tickets.id = 'workbot#' || requests.id
         and original = to_jsonb(requests) - 'tenant'
     )`,
  );
}

/** Saves again the contact of every document. */
export const mapContacts = () => copyContacts(query, { all: true });

const Ruled = z.object({ id: z.string(), changes: z.array(Change) });
const RuledTicket = Ruled.extend({
  title: z.string(),
  labels: z.array(z.string()),
  team: z.string().nullable(),
});
const RuledContact = Ruled.extend({
  company: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
});

/**
 * Applies the rules to every GitHub ticket and document's contact already
 * saved, so those from before a rule, or before its last edit, follow it too.
 * One that changes meanwhile is left for the next time.
 */
export async function applyRules(): Promise<void> {
  const [tickets, contacts] = await Promise.all([
    query(
      `select id, title, labels, team, changes from shared_tickets
       where source = 'github'`,
    ),
    query(
      `select id, company, email, phone, changes from contacts
       where source = 'document'`,
    ),
  ]);
  /** The rows the rules change, each with what it was. */
  const changed = <T extends object>(rows: T[], apply: (row: T) => object) =>
    JSON.stringify(
      rows
        .map((was) => ({ was, now: { ...was, ...apply(was) } }))
        .filter(({ was, now }) => JSON.stringify(was) !== JSON.stringify(now)),
    );
  await query(
    `update shared_tickets as saved
     set team = now->>'team', changes = now->'changes'
     from jsonb_to_recordset($1::text::jsonb) as c (was jsonb, now jsonb)
     where saved.id = was->>'id' and saved.title = was->>'title'
       and saved.labels = was->'labels'`,
    [changed(z.array(RuledTicket).parse(tickets), teamOf)],
  );
  await query(
    `update contacts as saved
     set company = now->>'company', phone = now->>'phone', changes = now->'changes'
     from jsonb_to_recordset($1::text::jsonb) as c (was jsonb, now jsonb)
     where saved.id = was->>'id'
       and (saved.company, saved.phone, saved.changes)
         is not distinct from (was->>'company', was->>'phone', was->'changes')`,
    [
      changed(z.array(RuledContact).parse(contacts), (contact) =>
        cleanContact(contact, contact.changes),
      ),
    ],
  );
}

/** What a webhook says happened to an issue: a deleted or transferred one leaves the copy, and any other is saved. */
export async function receiveIssue(
  action: string,
  issue: unknown,
  repository: string,
): Promise<void> {
  const ticket = ticketOf(issue, repository);
  if (action === "deleted" || action === "transferred") {
    await query(
      `with gone as (delete from shared_tickets where id = $1 returning id)
       insert into ticket_log (ticket, via, event)
       select id, 'webhook', 'gone' from gone`,
      [ticket.id],
    );
    return;
  }
  const filled = await pulledSince(repository);
  await saveTickets([ticket], filled ? { via: "webhook" } : undefined);
}

const columns = `id, source, title, state, assignee, labels, team, changes, link,
  ${utc("updated_at")} as "updatedAt"`;

/** The 100 most recently changed tickets, from every source, newest first. */
export async function listTickets(): Promise<Ticket[]> {
  const rows = await query(
    `select ${columns} from shared_tickets
     order by updated_at desc, id desc limit 100`,
  );
  return z.array(Ticket).parse(rows);
}

/**
 * The 20 most recently changed tickets, from every source or only `source`,
 * that have every one of the words in the title or the body, whatever the
 * letter case. No words find nothing.
 */
export async function findTickets(
  words: string,
  source?: Ticket["source"],
): Promise<Ticket[]> {
  const patterns = likePatterns(words);
  if (patterns.length === 0) return [];
  const rows = await query(
    `select ${columns} from shared_tickets
     where not exists (
       select from jsonb_array_elements_text($1::text::jsonb) as pattern
       where title not ilike pattern and body not ilike pattern
     ) and ($2::text is null or source = $2)
     order by updated_at desc, id desc limit 20`,
    [JSON.stringify(patterns), source ?? null],
  );
  return z.array(Ticket).parse(rows);
}

const Freshness = z.object({
  tickets: z.number(),
  contacts: z.number(),
  /** The median lag in seconds over 7 days, or null with none logged. */
  webhook: z.number().nullable(),
  pull: z.number().nullable(),
  /** What reconciliations found in the last day, and whether one finished in it. */
  missed: z.number(),
  gone: z.number(),
  reconciled: z.boolean(),
});

/** How much the copy holds and how far behind it runs. */
export async function freshness(): Promise<z.infer<typeof Freshness>> {
  const median = (via: Via) =>
    `percentile_cont(0.5) within group (order by lag)
       filter (where via = '${via}')`;
  const found = (event: string) =>
    `(count(*) filter (where via = 'reconciliation' and event = '${event}'
       and created_at > now() - interval '1 day'))::int`;
  const [row] = await query(
    `select
       (select count(*)::int from shared_tickets) as tickets,
       (select count(*)::int from contacts) as contacts,
       ${median("webhook")} as webhook, ${median("pull")} as pull,
       ${found("missed")} as missed, ${found("gone")} as gone,
       exists (
         select from syncs where reconciled_at > now() - interval '1 day'
       ) as reconciled
     from ticket_log where created_at > now() - interval '7 days'`,
  );
  return Freshness.parse(row);
}

/** When the repository's last complete pull started, as an ISO string in UTC, or null before the first. */
export async function lastSync(repository: string): Promise<string | null> {
  const [row] = await query<{ pulledAt: string }>(
    `select ${utc("pulled_at")} as "pulledAt" from syncs where source = $1`,
    [repository],
  );
  return row?.pulledAt ?? null;
}
