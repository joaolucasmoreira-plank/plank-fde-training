import { beforeEach, describe, expect, it } from "vitest";

import file from "../../content/defaults.json";

import { query } from "./db";
import { fileOf, getItem, listInbox, receive, updateItem } from "./inbox";
import type { InboxStatus } from "./inbox-options";
import * as limits from "./rate-limit";
import { deleteOld } from "./retention";
import { asOwner } from "./test-database";

const { retention } = file;

beforeEach(async () => {
  await asOwner(
    "truncate traces, ticket_log, page_reads, rate_limits, ticket_drafts, inbox, requests cascade",
  );
});

/** Writes one row for each age, in days, with the age as its name. */
const write = {
  traces: (age: number) =>
    query(
      `insert into traces (person, name, prompt, model, ok, created_at)
       values ('ana@example.com', 'chat', 'p@1', 'm', true, now() - make_interval(days => $1))`,
      [age],
    ),
  ticketLog: (age: number) =>
    query(
      `insert into ticket_log (ticket, via, event, created_at)
       values ('github#1', 'pull', 'gone', now() - make_interval(days => $1))`,
      [age],
    ),
  pageReads: (age: number) =>
    query(
      `insert into page_reads (outcome, created_at)
       values ('miss', now() - make_interval(days => $1))`,
      [age],
    ),
};
const tables = {
  traces: "traces",
  ticketLog: "ticket_log",
  pageReads: "page_reads",
};
const agesIn = async (table: string) =>
  (
    await query<{ age: number }>(
      `select extract(day from now() - created_at)::int as age from ${table} order by 1`,
    )
  ).map(({ age }) => age);

describe.each([
  ["traces", 90, "traceDays"],
  ["ticketLog", 30, "logDays"],
  ["pageReads", 30, "logDays"],
] as const)("the old %s", (kind, days, setting) => {
  beforeEach(async () => {
    for (const age of [0, 10, days - 1, days + 1]) await write[kind](age);
  });

  it("are deleted once, and the newer ones stay", async () => {
    expect(await deleteOld(kind)).toBe(1);
    expect(await agesIn(tables[kind])).toEqual([0, 10, days - 1]);
    expect(await deleteOld(kind)).toBe(0);
  });

  it("go sooner with a shorter period", async () => {
    expect(await deleteOld(kind, { ...retention, [setting]: 7 })).toBe(3);
    expect(await agesIn(tables[kind])).toEqual([0]);
  });
});

describe("an uploaded document", () => {
  const record = { vendor: "Acme", total: 120 };

  /** An item whose last step was `age` days ago. */
  async function item(
    status: InboxStatus,
    age: number,
    { filed = false } = {},
  ): Promise<string> {
    const { id } = await receive({
      name: "invoice.pdf",
      uploader: "ana@example.com",
      mediaType: "application/pdf",
      data: new Uint8Array([1, 2, 3]),
    });
    await updateItem(id, {
      status,
      kind: "invoice",
      data: record,
      confidence: { vendor: 0.5 },
      review: ["vendor"],
      error: filed ? null : "Acme isn't a vendor",
    });
    if (filed) {
      await query(
        `with request as (
           insert into requests (title, details, team, priority)
           values ('Pay Acme', 'An invoice.', 'finance', 'normal') returning id
         ), document as (
           insert into documents (request_id, kind, name, data, confidence, review, item_id)
           select id, 'letter', 'invoice.pdf', $2::text::jsonb, '{}', '[]', $1 from request
         )
         update inbox set request_id = (select id from request) where id = $1`,
        [
          id,
          JSON.stringify({
            sender: "Acme",
            recipient: null,
            date: null,
            subject: null,
            summary: null,
            email: null,
            phone: null,
          }),
        ],
      );
    }
    await query(
      "update inbox set updated_at = now() - make_interval(days => $2) where id = $1",
      [id, age],
    );
    return id;
  }

  const gone = "was deleted";

  it("that was filed loses only its file", async () => {
    const id = await item("stored", 31, { filed: true });
    const before = await getItem(id);

    expect(await deleteOld("uploads")).toBe(1);

    await expect(fileOf(id)).rejects.toThrow(gone);
    expect(await listInbox()).toEqual([before]);
    const fields = await query(
      "select data->>'sender' as sender from documents",
    );
    expect(fields).toEqual([{ sender: "Acme" }]);
    expect(await deleteOld("uploads")).toBe(0);
  });

  it("loses the fields the inbox holds once its request is deleted", async () => {
    const id = await item("stored", 31, { filed: true });
    await deleteOld("uploads");
    await query("delete from requests");

    expect(await deleteOld("uploads")).toBe(1);
    expect(await getItem(id)).toMatchObject({ data: null, review: null });
    expect(await deleteOld("uploads")).toBe(0);
  });

  it.each(["rejected", "expired", "failed"] as const)(
    "that was %s loses its fields too, and stays in the list",
    async (status) => {
      const id = await item(status, 31);
      const before = await getItem(id);

      expect(await deleteOld("uploads")).toBe(1);

      await expect(fileOf(id)).rejects.toThrow(gone);
      expect(await listInbox()).toEqual([
        { ...before, data: null, confidence: null, review: null, error: null },
      ]);
      expect(await deleteOld("uploads")).toBe(0);
    },
  );

  it.each(["received", "extracted", "awaiting_review"] as const)(
    "that is %s keeps its file, however old",
    async (status) => {
      const id = await item(status, 1_000);
      expect(await deleteOld("uploads")).toBe(0);
      expect((await fileOf(id)).data).toHaveLength(3);
    },
  );

  it("keeps its file for the customer's days", async () => {
    await item("stored", 29, { filed: true });
    expect(await deleteOld("uploads")).toBe(0);
    expect(await deleteOld("uploads", { ...retention, uploadDays: 28 })).toBe(
      1,
    );
  });
});

describe("the usage counts", () => {
  it("go once their window has ended, and the running ones stay", async () => {
    await limits.takeRateLimit(limits.chatReplyLimit, "ana@example.com");
    await query(
      `insert into rate_limits (key, window_start, count)
       values ('signin-send-ip:203.0.113.7', now() - interval '61 minutes', 3)`,
    );
    expect(await deleteOld("usageCounts")).toBe(1);
    expect(await query("select key from rate_limits")).toEqual([
      { key: "chat:ana@example.com" },
    ]);
  });

  it("have no window longer than the hour they're kept", () => {
    const windows = Object.values(limits).flatMap((limit) =>
      typeof limit === "object" ? [limit.windowSeconds] : [],
    );
    expect(windows.length).toBeGreaterThan(5);
    expect(Math.max(...windows)).toBeLessThanOrEqual(60 * 60);
  });
});

it("deletes the ticket drafts over a day old", async () => {
  await query(
    `insert into ticket_drafts (person, tool, input, preview, created_at) values
       ('ana@example.com', 'file_ticket', '{"key":"old"}', 'Old', now() - interval '25 hours'),
       ('ana@example.com', 'file_ticket', '{"key":"new"}', 'New', now() - interval '23 hours')`,
  );
  expect(await deleteOld("ticketDrafts")).toBe(1);
  expect(await query("select preview from ticket_drafts")).toEqual([
    { preview: "New" },
  ]);
});
