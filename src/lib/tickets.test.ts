import { InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { customer } from "@/lib/customer";
import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { type Connection, withConnection } from "@/lib/mcp";
import { createRequest } from "@/lib/requests/store";
import { schema } from "@/lib/schema";

import {
  applyRules,
  findTickets,
  freshness,
  lastSync,
  listTickets,
  mapRequests,
  pullTickets,
  receiveIssue,
  reconcile,
  reconcileTickets,
  saveTickets,
  syncTickets,
  ticketOf,
} from "./tickets";

// A GitHub in memory: an MCP server whose list_issues gives 2 issues a page,
// as the real one answers. No network.

const token = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    config: {
      ...actual.config,
      get githubMcpToken() {
        return token.value;
      },
    },
  };
});
vi.mock("@/lib/customer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/customer")>();
  return { ...actual, customer: { ...actual.customer } };
});
const withGitHub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/github", () => ({ withGitHub }));

type Issue = {
  number: number;
  title: string;
  body?: string;
  state: string;
  assignees: string[];
  labels?: string[];
  updated_at: string;
};
type Args = Record<string, unknown>;

const source = "acme/tickets";
let issues: Issue[];
let calls: Args[];
/** Changes an answer before it's sent, given how many calls came before. */
let tamper: (answer: unknown, index: number) => unknown;

const issue = (number: number, change: Partial<Issue> = {}): Issue => ({
  number,
  title: `Ticket ${number}`,
  body: `Body ${number}`,
  state: "OPEN",
  assignees: [],
  updated_at: `2026-12-28T10:${number}0:00Z`,
  ...change,
});

function listIssues(args: Args) {
  const { since, state, after } = args as Record<string, string | undefined>;
  calls.push(args);
  const matching = issues
    .filter(
      (issue) =>
        (!since || issue.updated_at >= since) &&
        (!state || issue.state === state),
    )
    .sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  const start = after ? Number(after) : 0;
  const end = start + 2;
  const hasNextPage = end < matching.length;
  return tamper(
    {
      issues: matching.slice(start, end),
      pageInfo: { hasNextPage, ...(hasNextPage && { endCursor: `${end}` }) },
    },
    calls.length - 1,
  );
}

async function github<T>(fn: (connection: Connection) => Promise<T>) {
  const server = new McpServer({ name: "github", version: "1.0.0" });
  server.registerTool(
    "list_issues",
    { inputSchema: z.looseObject({}) },
    async (args) => ({
      content: [{ type: "text", text: JSON.stringify(listIssues(args)) }],
    }),
  );
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  return withConnection(client, fn);
}

const pull = () => github(({ call }) => pullTickets(call, source));
const runReconcile = () => github(({ call }) => reconcileTickets(call, source));
/** Has the last complete pull start at this time. */
const pulledAt = (time: string) =>
  query("update syncs set pulled_at = $1", [time]);
const log = () =>
  query("select ticket, via, event, lag from ticket_log order by ticket, id");
/** A time some seconds ago, as GitHub writes it. */
const ago = (seconds: number) =>
  new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d+/, "");
const fromLabel = {
  rule: "team-from-label",
  field: "team",
  before: null,
  after: "finance",
};
const numberOf = ({ id }: { id: string }) => Number(id.split("#")[1]);
const numbers = async () => (await listTickets()).map(numberOf);

beforeEach(async () => {
  await asOwner("truncate requests cascade");
  await asOwner("truncate shared_tickets, contacts, syncs, ticket_log");
  issues = [issue(1), issue(2), issue(3)];
  calls = [];
  tamper = (answer) => answer;
  token.value = "github_pat_test";
  customer.ticketRepository = source;
  withGitHub.mockReset().mockImplementation(github);
});

describe("pullTickets", () => {
  it("reads everything the first time, across pages, with no start date", async () => {
    issues[0] = issue(1, {
      state: "CLOSED",
      assignees: ["ana", "bo"],
      labels: ["finance", "urgent"],
    });
    issues[1] = issue(2, { body: undefined });

    expect(await pull()).toBe(3);

    expect(calls).toEqual([
      {
        owner: "acme",
        repo: "tickets",
        orderBy: "UPDATED_AT",
        direction: "ASC",
        perPage: 100,
      },
      expect.objectContaining({ after: "2" }),
    ]);
    expect(calls[1]).not.toHaveProperty("since");
    const [third, second, first] = await findTickets("ticket");
    expect(third).toEqual({
      id: "github#3",
      source: "github",
      title: "Ticket 3",
      state: "open",
      assignee: null,
      labels: [],
      team: null,
      changes: [],
      link: "https://github.com/acme/tickets/issues/3",
      updatedAt: "2026-12-28T10:30:00Z",
    });
    expect(second.id).toBe("github#2");
    expect(await query("select body from shared_tickets order by id")).toEqual([
      { body: "Body 1" },
      { body: "" },
      { body: "Body 3" },
    ]);
    expect(first).toMatchObject({
      state: "closed",
      assignee: "ana",
      labels: ["finance", "urgent"],
    });
  });

  it("then asks from 5 minutes before the last complete pull, and updates what changed", async () => {
    await pull();
    await pulledAt("2026-12-28T10:30:00Z");
    calls = [];
    issues[0] = issue(1, {
      state: "CLOSED",
      updated_at: "2026-12-28T11:00:00Z",
    });

    // Ticket 3, the newest of the last pull, and ticket 1, closed since.
    expect(await pull()).toBe(2);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ since: "2026-12-28T10:25:00Z" });
    expect(await numbers()).toEqual([1, 3, 2]);
    expect((await listTickets())[0].state).toBe("closed");
  });

  it("reads again a ticket edited twice in one second during the last pull", async () => {
    const updated_at = "2026-12-28T10:29:58Z";
    issues[0] = issue(1, { updated_at });
    await pull();
    await pulledAt("2026-12-28T10:30:00Z");
    issues[0] = issue(1, { updated_at, title: "Second edit" });

    await pull();

    expect((await listTickets())[1].title).toBe("Second edit");
  });

  it("finds a change older than one the webhook brought", async () => {
    await pull();
    await pulledAt("2026-12-28T10:30:00Z");
    issues[0] = issue(1, {
      title: "Missed",
      updated_at: "2026-12-28T11:00:00Z",
    });
    issues[1] = issue(2, {
      title: "Delivered",
      updated_at: "2026-12-28T12:00:00Z",
    });
    await receiveIssue("edited", issues[1], source);

    await pull();

    expect((await listTickets()).map(({ title }) => title)).toEqual([
      "Delivered",
      "Missed",
      "Ticket 3",
    ]);
  });

  it("logs the lag of what changed, but not of a comment, or of the first fill", async () => {
    await pull();
    expect(await log()).toEqual([]);
    await pulledAt("2026-12-28T10:30:00Z");
    issues[0] = issue(1, { state: "CLOSED", updated_at: ago(90) });
    // A comment moves the date and nothing else.
    issues[1] = issue(2, { updated_at: ago(60) });
    // GitHub's clock can be ahead of ours.
    issues.push(issue(4, { updated_at: ago(-60) }));

    await pull();
    await pull();

    const [first, ahead, ...rest] = await log();
    expect(first).toMatchObject({
      ticket: "github#1",
      via: "pull",
      event: "saved",
    });
    expect(first.lag).toBeGreaterThanOrEqual(90);
    expect(first.lag).toBeLessThan(100);
    expect(ahead).toMatchObject({ ticket: "github#4", lag: 0 });
    expect(rest).toEqual([]);
    expect((await listTickets()).map(numberOf)).toEqual([4, 2, 1, 3]);
  });

  it("logs nothing when a first fill that stopped partway goes on", async () => {
    tamper = (answer, index) => (index === 1 ? {} : answer);
    await expect(pull()).rejects.toThrow();
    tamper = (answer) => answer;

    await pull();

    expect(await numbers()).toHaveLength(3);
    expect(await log()).toEqual([]);
  });

  it("records a pull that finds nothing", async () => {
    issues = [];
    expect(await lastSync(source)).toBeNull();

    expect(await pull()).toBe(0);

    expect(await lastSync(source)).toMatch(/^\d{4}-\d\d-\d\dT[\d:]{8}Z$/);
  });

  it("records the time of a pull with nothing new", async () => {
    await pull();
    await query("update syncs set pulled_at = '2026-01-01T00:00:00Z'");

    await pull();

    expect(await lastSync(source)).not.toBe("2026-01-01T00:00:00Z");
  });

  it("keeps the pages it saved when it stops partway, and misses nothing next time", async () => {
    tamper = (answer, index) => (index === 1 ? {} : answer);

    await expect(pull()).rejects.toThrow();

    expect(await numbers()).toEqual([2, 1]);
    expect(await lastSync(source)).toBeNull();

    // A ticket already saved changes before the next pull.
    issues[0] = issue(1, { updated_at: "2026-12-28T11:00:00Z" });
    tamper = (answer) => answer;
    await pull();
    expect(await numbers()).toEqual([1, 3, 2]);
    expect(await lastSync(source)).not.toBeNull();
  });

  it("never replaces a ticket with an older version", async () => {
    // While this pull waits for its first page, another one saves a newer
    // version of ticket 1.
    await github(async ({ call }) => {
      let first = true;
      await pullTickets(async (name, args) => {
        const answer = await call(name, args);
        if (first) {
          first = false;
          const old = issues[0];
          issues[0] = issue(1, {
            title: "Newer",
            updated_at: "2026-12-28T11:00:00Z",
          });
          await pull();
          issues[0] = old;
        }
        return answer;
      }, source);
    });

    const saved = await listTickets();
    expect(saved).toHaveLength(3);
    expect(saved[0]).toMatchObject({ id: "github#1", title: "Newer" });
  });

  it("drops the characters Postgres refuses", async () => {
    issues = [issue(1, { title: "Pay\0 it", body: "Half \ud800 a pair" })];

    await pull();

    expect(await query("select title, body from shared_tickets")).toEqual([
      { title: "Pay it", body: "Half  a pair" },
    ]);
  });

  it.each([
    ["no list of issues", { pageInfo: { hasNextPage: false } }],
    ["no page information", { issues: [] }],
    [
      "another page but no cursor",
      { issues: [], pageInfo: { hasNextPage: true } },
    ],
    [
      "the same cursor again",
      { issues: [], pageInfo: { hasNextPage: true, endCursor: "2" } },
    ],
    ...(["number", "title", "state", "updated_at"] as const).map(
      (field): [string, object] => [
        `an issue without its ${field}`,
        {
          issues: [{ ...issue(1), [field]: undefined }],
          pageInfo: { hasNextPage: false },
        },
      ],
    ),
    [
      "a state it doesn't know",
      {
        issues: [issue(1, { state: "MERGED" })],
        pageInfo: { hasNextPage: false },
      },
    ],
  ])("fails on an answer with %s", async (_, answer) => {
    tamper = () => answer;

    await expect(pull()).rejects.toThrow();

    expect(await numbers()).toEqual([]);
    expect(await lastSync(source)).toBeNull();
  });
});

describe("reconcileTickets", () => {
  it("asks for the open and the closed issues by name, then what changed since", async () => {
    issues[0] = issue(1, { state: "CLOSED" });

    expect(await runReconcile()).toEqual({ read: 3, gone: 0 });

    expect(calls.map(({ state, since }) => [state, typeof since])).toEqual([
      ["OPEN", "undefined"],
      ["CLOSED", "undefined"],
      [undefined, "string"],
    ]);
    // It filled an empty copy, so nothing was missed.
    expect(await log()).toEqual([]);
    expect(await freshness()).toMatchObject({ reconciled: true });
    expect(await lastSync(source)).not.toBeNull();
  });

  it("fixes the ticket that changed unseen, and drops the one that vanished", async () => {
    await pull();
    await createRequest({ title: "Chairs", details: "3 broken chairs." });
    issues = [issue(2, { title: "Edited", updated_at: ago(120) }), issue(3)];

    expect(await runReconcile()).toEqual({ read: 2, gone: 1 });

    expect((await listTickets()).map(({ title }) => title)).toEqual([
      "Chairs",
      "Edited",
      "Ticket 3",
    ]);
    expect(await log()).toEqual([
      {
        ticket: "github#1",
        via: "reconciliation",
        event: "gone",
        lag: null,
      },
      {
        ticket: "github#2",
        via: "reconciliation",
        event: "missed",
        lag: expect.any(Number),
      },
    ]);
    // A second one finds nothing left to do.
    expect(await runReconcile()).toEqual({ read: 2, gone: 0 });
    expect(await log()).toHaveLength(2);
  });

  it("drops nothing when it fails partway", async () => {
    await pull();
    issues = [issue(2, { state: "CLOSED" }), issue(3)];
    const start = calls.length;
    tamper = (answer, index) => (index === start + 1 ? {} : answer);

    await expect(runReconcile()).rejects.toThrow();

    expect(await numbers()).toHaveLength(3);
    expect(await freshness()).toMatchObject({ gone: 0, reconciled: false });
  });

  it("drops nothing when it can't record that it finished", async () => {
    await pull();
    issues = [issue(2), issue(3)];
    await asOwner(
      "alter table syncs add constraint refuse check (reconciled_at is null)",
    );

    try {
      await expect(runReconcile()).rejects.toThrow("refuse");
    } finally {
      await asOwner("alter table syncs drop constraint refuse");
    }

    expect(await numbers()).toHaveLength(3);
    expect(await log()).toEqual([]);
  });

  it("drops nothing when GitHub lists no issues at all", async () => {
    await pull();
    issues = [];

    await expect(runReconcile()).rejects.toThrow("GitHub listed no issues");

    expect(await numbers()).toHaveLength(3);
  });

  it("keeps an issue that is created, closed or reopened while it runs", async () => {
    issues[1] = issue(2, { state: "CLOSED" });
    await pull();
    const start = calls.length;
    tamper = (answer, index) => {
      // Once the open ones are read, ticket 2 opens again: neither list has it.
      if (index === start) {
        issues[1] = issue(2, { updated_at: ago(0) });
        issues.push(issue(4, { updated_at: ago(0) }));
      }
      return answer;
    };

    expect(await runReconcile()).toEqual({ read: 4, gone: 0 });

    expect((await numbers()).toSorted()).toEqual([1, 2, 3, 4]);
  });

  it("keeps a ticket the webhook saved after the last list was read", async () => {
    await pull();
    issues = [issue(2), issue(3)];
    await github(({ call }) =>
      reconcileTickets(async (name, args) => {
        const answer = await call(name, args);
        if (args?.since) {
          await receiveIssue(
            "reopened",
            issue(1, { updated_at: ago(0) }),
            source,
          );
        }
        return answer;
      }, source),
    );

    expect((await numbers()).toSorted()).toEqual([1, 2, 3]);
  });
});

describe("receiveIssue", () => {
  it("saves a change with its lag, and never replaces a newer version", async () => {
    await pull();
    await receiveIssue(
      "edited",
      issue(1, { title: "New", updated_at: ago(2) }),
      source,
    );
    await receiveIssue(
      "edited",
      issue(1, { title: "Late", updated_at: ago(60) }),
      source,
    );

    expect((await listTickets())[0].title).toBe("New");
    const logged = await log();
    expect(logged).toMatchObject([
      { ticket: "github#1", via: "webhook", event: "saved" },
    ]);
    expect(logged[0].lag).toBeGreaterThanOrEqual(2);
    expect(logged[0].lag).toBeLessThan(10);
  });

  it.each(["deleted", "transferred"])(
    "drops a %s issue once",
    async (action) => {
      await pull();

      await receiveIssue(action, issue(1), source);
      await receiveIssue(action, issue(1), source);

      expect(await numbers()).toEqual([3, 2]);
      expect(await log()).toEqual([
        { ticket: "github#1", via: "webhook", event: "gone", lag: null },
      ]);
    },
  );
});

describe("mapRequests", () => {
  it("writes the ticket that is missing or out of step, and leaves the others", async () => {
    for (const title of ["Missing", "Stale", "Fine"]) {
      await createRequest({ title, details: "Details." });
    }
    await query("delete from shared_tickets where title = 'Missing'");
    await query(
      `update shared_tickets set original = '{}', title = 'Old' where title = 'Stale'`,
    );
    const fine = () =>
      query(`select shared_tickets.xmin::text as ticket, requests.xmin::text as request
        from shared_tickets join requests on 'workbot#' || requests.id = shared_tickets.id
        where requests.title = 'Fine'`);
    const [untouched] = await fine();

    await mapRequests();

    expect((await listTickets()).map(({ title }) => title).toSorted()).toEqual([
      "Fine",
      "Missing",
      "Stale",
    ]);
    expect(await fine()).toEqual([untouched]);
  });
});

describe("freshness", () => {
  it("has no lag and no findings with nothing logged", async () => {
    expect(await freshness()).toEqual({
      tickets: 0,
      contacts: 0,
      webhook: null,
      pull: null,
      missed: 0,
      gone: 0,
      reconciled: false,
    });
  });

  it("takes the medians of 7 days, and what the last day's reconciliations found", async () => {
    await query(
      `insert into ticket_log (ticket, via, event, lag, created_at)
       select 'github#1', via, event, lag, now() - age::interval
       from (values
         ('webhook', 'saved', 1, '1 hour'), ('webhook', 'saved', 2, '6 days'),
         ('webhook', 'saved', 90, '1 hour'), ('webhook', 'saved', 900, '8 days'),
         ('webhook', 'gone', null, '1 hour'),
         ('pull', 'saved', 60, '1 hour'), ('pull', 'saved', 120, '1 hour'),
         ('reconciliation', 'missed', 9, '1 hour'),
         ('reconciliation', 'missed', 9, '2 days'),
         ('reconciliation', 'saved', 1, '1 hour'),
         ('reconciliation', 'gone', null, '1 hour')
       ) as entry (via, event, lag, age)`,
    );

    expect(await freshness()).toMatchObject({
      webhook: 2,
      pull: 90,
      missed: 1,
      gone: 1,
    });
  });
});

describe("syncTickets and reconcile", () => {
  it("pulls the customer's repository", async () => {
    expect(await syncTickets()).toBe(3);
    expect(calls[0]).toMatchObject({ owner: "acme", repo: "tickets" });
  });

  it("reconciles the customer's repository", async () => {
    expect(await reconcile()).toEqual({ read: 3, gone: 0 });
  });

  it.each([
    ["a token", () => (token.value = undefined)],
    ["a repository", () => (customer.ticketRepository = undefined)],
  ])("does nothing without %s", async (_, remove) => {
    remove();

    expect(await syncTickets()).toBeNull();
    expect(await reconcile()).toBeNull();
    expect(withGitHub).not.toHaveBeenCalled();
  });
});

describe("ticketOf", () => {
  const listed = {
    number: 7,
    title: "Printer jams",
    state: "CLOSED",
    user: { login: "Ana" },
    assignees: ["bo"],
    labels: ["finance"],
    updated_at: "2026-12-28T10:00:00Z",
  };
  /** The same issue as a webhook delivers it. */
  const delivered = {
    ...listed,
    body: null,
    state: "closed",
    user: { login: "Ana", id: 1 },
    assignees: [{ login: "bo", id: 2 }],
    labels: [{ id: 3, name: "finance", color: "ededed" }],
  };
  const shape = (issue: object) => {
    const { original, people, ...ticket } = ticketOf(issue, source);
    expect(original).toEqual(issue);
    return { ...ticket, people: people.map(({ login }) => login) };
  };

  it("gives the same ticket listed or from a webhook", () => {
    expect(shape(listed)).toEqual({
      id: "github#7",
      number: 7,
      title: "Printer jams",
      body: "",
      state: "closed",
      assignee: "bo",
      labels: ["finance"],
      team: "finance",
      changes: [fromLabel],
      link: "https://github.com/acme/tickets/issues/7",
      updatedAt: "2026-12-28T10:00:00Z",
      people: ["Ana", "bo"],
    });
    expect(shape(delivered)).toEqual(shape(listed));
  });

  // How GitHub's MCP server gave these titles on 2026-12-29. For <Modal>, its source says so.
  it.each([
    [
      `A & B &amp; C &lt;d&gt; &quot;q&quot; "x" 'y' &#39;z`,
      `A & B & C &lt;d&gt; "q" "x" 'y' 'z`,
      `A & B & C <d> "q" "x" 'y' 'z`,
    ],
    [
      "I <3 it, 5 < 6, a <= b",
      "I &lt;3 it, 5 &lt; 6, a &lt;= b",
      "I <3 it, 5 < 6, a <= b",
    ],
    ["<Button> breaks & <!-- c --> end", " breaks &  end", "breaks &  end"],
    ["<Modal>", "", "Untitled"],
    ["a<b then more", "a", "a"],
    ["<script>alert(1)</script> after", " after", "after"],
    [
      "List<string> and x -> y => z",
      "List and x -&gt; y =&gt; z",
      "List and x -> y => z",
    ],
  ])("reads the title %j the same both ways", (typed, given, title) => {
    expect(ticketOf({ ...delivered, title: typed }, source).title).toBe(title);
    expect(ticketOf({ ...listed, title: given }, source).title).toBe(title);
  });

  it("takes the invisible characters out of a body, as GitHub's server does", () => {
    const body = "x\u200by \ufeffz <b>bold</b> 5 > 4";
    expect(ticketOf({ ...delivered, body }, source).body).toBe(
      "xy z <b>bold</b> 5 > 4",
    );
  });

  it("reads a missing list and an empty one the same", () => {
    const missing: Partial<typeof listed> = { ...listed };
    delete missing.assignees;
    delete missing.labels;

    expect(shape(missing)).toEqual(
      shape({ ...delivered, assignees: [], labels: [] }),
    );
  });

  it("saves both as one row, which the second leaves as it was", async () => {
    const row = () =>
      query("select xmin::text, shared_tickets.* from shared_tickets");
    await saveTickets([ticketOf(listed, source)]);
    const [saved] = await row();
    expect(saved).toMatchObject({
      team: "finance",
      changes: [fromLabel],
      original: listed,
    });

    await saveTickets([ticketOf(delivered, source)]);

    expect(await row()).toEqual([saved]);
  });

  it("saves the author and the assignees as contacts, once each", async () => {
    await saveTickets([ticketOf(listed, source)]);
    await saveTickets([
      ticketOf({ ...listed, number: 8, assignees: ["ANA"] }, source),
    ]);

    expect(
      await query(
        "select id, source, name, company, email, phone, original from contacts order by id",
      ),
    ).toEqual(
      ["Ana", "bo"].map((login) => ({
        id: `github#${login.toLowerCase()}`,
        source: "github",
        name: login,
        company: null,
        email: null,
        phone: null,
        original: { login },
      })),
    );
  });

  it("works its team out again when its title changes, and records it once", async () => {
    const saved = () =>
      query("select team, changes from shared_tickets") as Promise<
        { team: string | null; changes: { rule: string }[] }[]
      >;
    const save = (title: string, minute: number) =>
      saveTickets([
        ticketOf(
          issue(1, {
            title,
            body: "Refund the invoice",
            updated_at: `2026-12-28T11:0${minute}:00Z`,
          }),
          source,
        ),
      ]);

    await save("Printer jams", 1);
    await save("Printer jams", 2);
    expect(await saved()).toEqual([
      {
        team: "operations",
        changes: [
          {
            rule: "team-operations",
            field: "team",
            before: null,
            after: "operations",
          },
        ],
      },
    ]);

    await save("Customer waits", 3);
    expect(await saved()).toMatchObject([
      { team: "support", changes: [{ rule: "team-support" }] },
    ]);

    await save("Something else", 4);
    expect(await saved()).toEqual([{ team: null, changes: [] }]);
  });
});

describe("rows from before the rules", () => {
  /** Has every ticket look as it did before the rules. */
  const forget = () =>
    query("update shared_tickets set team = null, changes = '[]'");
  const teams = () =>
    query("select id, team, changes from shared_tickets order by id");

  beforeEach(async () => {
    issues = [issue(1, { title: "Refund late" }), issue(2)];
    await pull();
  });

  it("get their team from a reconciliation, which counts nothing as missed", async () => {
    const ruled = await teams();
    expect(ruled[0]).toMatchObject({ team: "finance" });
    await forget();

    await runReconcile();

    expect(await teams()).toEqual(ruled);
    expect(await log()).toEqual([]);
  });

  it("get the rules from the sync, once, and a request keeps its team", async () => {
    await createRequest({
      title: "Pay the invoice",
      details: "It's due.",
      team: "people",
    });
    const ruled = await teams();
    await forget();
    await query(
      "update shared_tickets set team = 'people' where source = 'workbot'",
    );
    await query(
      `insert into contacts (id, source, email, phone, original)
       values ('document#a@acme.example', 'document', 'a@acme.example',
         '(209) 555-0147', '{"kind": "email"}')`,
    );
    const rows = async () => [
      ...(await query("select xmin::text, * from shared_tickets order by id")),
      ...(await query("select xmin::text, * from contacts")),
    ];

    await applyRules();

    expect(await teams()).toEqual(ruled);
    expect(await log()).toEqual([]);
    expect(await query("select company, phone, changes from contacts")).toEqual(
      [
        {
          company: "Acme",
          phone: "+12095550147",
          changes: [
            {
              rule: "phone-format",
              field: "phone",
              before: "(209) 555-0147",
              after: "+12095550147",
            },
            {
              rule: "company-from-email",
              field: "company",
              before: null,
              after: "Acme",
            },
          ],
        },
      ],
    );
    const saved = await rows();
    await applyRules();
    expect(await rows()).toEqual(saved);
  });
});

describe("tickets from before they had one shape", () => {
  const old = (title: string) =>
    query(
      `insert into tickets (source, number, title, body, state, assignee, labels, link, updated_at)
       values ($1, 1, $2, 'Old text', 'closed', 'ana', '["finance"]',
         'https://github.com/acme/tickets/issues/1', '2026-12-28T10:10:00Z')`,
      [source, title],
    );
  const open = async () => {
    await asOwner(...schema);
  };

  it("move to their new ids once, and opening again changes nothing", async () => {
    await old("Printer");
    await open();
    const moved = () =>
      query("select xmin::text, shared_tickets.* from shared_tickets");
    const rows = await moved();
    expect(rows).toEqual([
      expect.objectContaining({
        id: "github#1",
        title: "Printer",
        body: "Old text",
        state: "closed",
        assignee: "ana",
        labels: ["finance"],
        team: null,
        original: null,
      }),
    ]);

    await open();

    expect(await moved()).toEqual(rows);
    expect(await query("select from tickets")).toEqual([]);
  });

  it("are read again by the next pull, which fills their original", async () => {
    await old("Ticket 1");
    await open();

    await pull();

    expect(calls[0]).not.toHaveProperty("since");
    expect(
      await query("select original from shared_tickets where original is null"),
    ).toEqual([]);
  });

  it("replace an older version, and are read again by the next pull", async () => {
    await pull();
    await query(
      `update shared_tickets set team = 'it', updated_at = '2026-12-28T10:05:00Z'
       where id = 'github#1'`,
    );
    await old("Newer");
    await open();

    const row = () =>
      query(
        `select title, body, state, team, original is null as unread
         from shared_tickets where id = 'github#1'`,
      );
    expect(await row()).toEqual([
      {
        title: "Newer",
        body: "Old text",
        state: "closed",
        team: "it",
        unread: true,
      },
    ]);
    expect(await query("select from tickets")).toEqual([]);

    await pulledAt("2026-12-28T10:30:00Z");
    issues[0] = issue(1, {
      title: "Newest",
      updated_at: "2026-12-28T11:00:00Z",
    });
    await pull();
    expect(await row()).toMatchObject([
      { title: "Newest", team: null, unread: false },
    ]);
  });

  it("never replace a newer version an old deployment didn't see", async () => {
    await pull();
    await old("Stale");
    await open();

    expect((await findTickets("body 1"))[0].title).toBe("Ticket 1");
    expect(await query("select from tickets")).toEqual([]);
  });
});

describe("listTickets", () => {
  it("gives the 100 most recently changed, requests included", async () => {
    await query(
      `insert into shared_tickets (id, source, title, body, state, link, updated_at)
       select 'github#' || n, 'github', 'Ticket', '', 'open',
         'https://example.com', timestamptz '2026-01-01' + n * interval '1 minute'
       from generate_series(1, 101) as n`,
    );
    await createRequest({ title: "Chairs", details: "3 broken chairs." });

    const listed = await listTickets();
    expect(listed[0]).not.toHaveProperty("body");
    expect(listed).toHaveLength(100);
    expect(listed[0]).toMatchObject({
      source: "workbot",
      title: "Chairs",
      team: "operations",
    });
    expect(listed[1].id).toBe("github#101");
    expect(listed.at(-1)!.id).toBe("github#3");
  });
});

describe("findTickets", () => {
  beforeEach(async () => {
    issues = [
      issue(1, { title: "Printer is broken", body: "Paper jam in Leeds" }),
      issue(2, { title: "Discount", body: "Give 10% off_peak, C:\\temp" }),
      issue(3, { title: "Leeds delivery", body: "3 boxes short" }),
    ];
    await pull();
  });

  const found = async (words: string) =>
    (await findTickets(words)).map(numberOf);

  it("finds requests too, and says which source each is from", async () => {
    const { id } = await createRequest({
      title: "Leeds office",
      details: "No heating.",
    });

    expect(
      (await findTickets("leeds")).map(({ id, source }) => ({ id, source })),
    ).toEqual([
      { id: `workbot#${id}`, source: "workbot" },
      { id: "github#3", source: "github" },
      { id: "github#1", source: "github" },
    ]);
  });

  it.each([
    ["one word, newest change first", "leeds", [3, 1]],
    ["words split between title and body", "PRINTER  leeds", [1]],
    ["nothing when one word is missing", "printer boxes", []],
    ["a percent sign as itself", "10%", [2]],
    ["not everything for a percent sign in a word", "p%r", []],
    ["an underscore as itself", "f_p", [2]],
    ["not any character for an underscore", "l_eds", []],
    ["a backslash as itself", "c:\\t", [2]],
    ["nothing for no words", "  ", []],
  ])("finds %s", async (_, words, expected) => {
    expect(await found(words)).toEqual(expected);
  });
});
