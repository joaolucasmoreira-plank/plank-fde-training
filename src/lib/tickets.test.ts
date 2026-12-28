import { InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { customer } from "@/lib/customer";
import { query } from "@/lib/db";
import { type Connection, withConnection } from "@/lib/mcp";

import {
  findTickets,
  lastSync,
  listTickets,
  pullTickets,
  syncTickets,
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
const numbers = async () =>
  (await listTickets(source)).map(({ number }) => number);

beforeEach(async () => {
  await query("truncate tickets, syncs");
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
    const [third, second, first] = await findTickets(source, "ticket");
    expect(third).toEqual({
      number: 3,
      title: "Ticket 3",
      body: "Body 3",
      state: "open",
      assignee: null,
      labels: [],
      link: "https://github.com/acme/tickets/issues/3",
      updatedAt: "2026-12-28T10:30:00Z",
    });
    expect(second.body).toBe("");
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
    expect((await listTickets(source))[0].state).toBe("closed");
  });

  it("reads again a ticket edited twice in one second during the last pull", async () => {
    const updated_at = "2026-12-28T10:29:58Z";
    issues[0] = issue(1, { updated_at });
    await pull();
    issues[0] = issue(1, { updated_at, title: "Second edit" });

    await pull();

    expect((await listTickets(source))[1].title).toBe("Second edit");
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

    const saved = await listTickets(source);
    expect(saved).toHaveLength(3);
    expect(saved[0]).toMatchObject({ number: 1, title: "Newer" });
  });

  it("drops the characters Postgres refuses", async () => {
    issues = [issue(1, { title: "Pay\0 it", body: "Half \ud800 a pair" })];

    await pull();

    expect((await findTickets(source, "pay"))[0]).toMatchObject({
      title: "Pay it",
      body: "Half  a pair",
    });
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

describe("listTickets", () => {
  it("gives the 100 most recently changed of its source", async () => {
    await query(
      `insert into tickets
       select s, n, 'Ticket', '', 'open', null, '[]', 'https://example.com',
         timestamptz '2026-01-01' + n * interval '1 minute'
       from generate_series(1, 101) as n, unnest(array[$1, 'acme/other']) as s`,
      [source],
    );

    const listed = await numbers();
    expect((await listTickets(source))[0]).not.toHaveProperty("body");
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
    (await findTickets(source, words)).map(({ number }) => number);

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
