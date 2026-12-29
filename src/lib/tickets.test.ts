import { InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { customer } from "@/lib/customer";
import { query } from "@/lib/db";
import { type Connection, withConnection } from "@/lib/mcp";
import { createRequest } from "@/lib/requests/store";
import { schema } from "@/lib/schema";

import {
  findTickets,
  lastSync,
  listTickets,
  pullTickets,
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
  const { since, after } = args as { since?: string; after?: string };
  calls.push(args);
  const matching = issues
    .filter(({ updated_at }) => !since || updated_at >= since)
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
const numberOf = ({ id }: { id: string }) => Number(id.split("#")[1]);
const numbers = async () => (await listTickets()).map(numberOf);

beforeEach(async () => {
  await query("truncate requests cascade");
  await query("truncate shared_tickets, contacts, syncs");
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

  it("then asks from 5 minutes before its newest change, and updates what changed", async () => {
    await pull();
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
    issues[0] = issue(1, { updated_at, title: "Second edit" });

    await pull();

    expect((await listTickets())[1].title).toBe("Second edit");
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

describe("syncTickets", () => {
  it("pulls the customer's repository", async () => {
    expect(await syncTickets()).toBe(3);
    expect(calls[0]).toMatchObject({ owner: "acme", repo: "tickets" });
  });

  it.each([
    ["a token", () => (token.value = undefined)],
    ["a repository", () => (customer.ticketRepository = undefined)],
  ])("does nothing without %s", async (_, remove) => {
    remove();

    expect(await syncTickets()).toBeNull();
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
      link: "https://github.com/acme/tickets/issues/7",
      updatedAt: "2026-12-28T10:00:00Z",
      people: ["Ana", "bo"],
    });
    expect(shape(delivered)).toEqual(shape(listed));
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
    expect(saved).toMatchObject({ team: null, changes: [], original: listed });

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

  it("keeps a team and changes set here when GitHub's ticket changes", async () => {
    await saveTickets([ticketOf(listed, source)]);
    await query(
      `update shared_tickets set team = 'finance', changes = '["a rule"]'`,
    );

    await saveTickets([
      ticketOf(
        { ...listed, title: "New", updated_at: "2026-12-28T11:00:00Z" },
        source,
      ),
    ]);

    expect(
      await query("select title, team, changes from shared_tickets"),
    ).toEqual([{ title: "New", team: "finance", changes: ["a rule"] }]);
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
    for (const statement of schema) await query(statement);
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

  it("replace an older version, keep its team, and are read again by the next pull", async () => {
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

    issues[0] = issue(1, {
      title: "Newest",
      updated_at: "2026-12-28T11:00:00Z",
    });
    await pull();
    expect(await row()).toMatchObject([
      { title: "Newest", team: "it", unread: false },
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
  it("gives the 100 most recently changed of GitHub's, and no request", async () => {
    await query(
      `insert into shared_tickets (id, source, title, body, state, link, updated_at)
       select 'github#' || n, 'github', 'Ticket', '', 'open',
         'https://example.com', timestamptz '2026-01-01' + n * interval '1 minute'
       from generate_series(1, 101) as n`,
    );
    await createRequest({ title: "Chairs", details: "3 broken chairs." });

    const listed = await numbers();
    expect((await listTickets())[0]).not.toHaveProperty("body");
    expect(listed).toHaveLength(100);
    expect(listed[0]).toBe(101);
    expect(listed.at(-1)).toBe(2);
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
