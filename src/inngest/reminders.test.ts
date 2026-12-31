import { InngestTestEngine } from "@inngest/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { receive, updateItem } from "@/lib/inbox";
import { listNotifications } from "@/lib/notify";
import {
  createRequest,
  updateRequest,
  updateRequestStatus,
} from "@/lib/requests/store";
import { giveRole } from "@/lib/roles";

import { config } from "@/lib/config";

import { reminders } from "./reminders";

// Every step runs for real against the embedded database, on rows backdated
// with SQL.

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    config: {
      ...actual.config,
      adminEmails: ["ada@example.com", "grace@example.com"],
    },
  };
});

beforeEach(async () => {
  await asOwner("truncate requests, inbox, notifications, roles cascade");
});

/** An inbox item waiting for a review since `hours` ago. */
async function waiting(name: string, hours: number) {
  const item = await receive({
    name,
    uploader: "ana@example.com",
    mediaType: "application/pdf",
    data: new TextEncoder().encode("%PDF-1.7"),
  });
  await updateItem(item.id, { status: "awaiting_review" });
  await query(
    `update inbox set updated_at = now() - make_interval(hours => $2) where id = $1`,
    [item.id, hours],
  );
  return item;
}

/** A request created `days` ago. */
async function request(title: string, days: number) {
  const created = await createRequest({
    title,
    details: "It needs doing.",
    team: "it",
    priority: "normal",
  });
  await query(
    `update requests set created_at = now() - make_interval(days => $2) where id = $1`,
    [created.id, days],
  );
  return created;
}

const run = () =>
  new InngestTestEngine({
    function: reminders,
    events: [{ name: "reminders/requested", data: {} }],
  }).execute();

describe("reminders", () => {
  it("reminds the admins of old reviews and checks in on old open requests", async () => {
    const old = await waiting("old.pdf", 25);
    await waiting("fresh.pdf", 2);
    const stale = await request("Replace the office printer", 8);
    const done = await request("Order chairs", 8);
    await updateRequestStatus(done.id, "done");
    await request("Fix the VPN", 2);

    const { result, error, ctx } = await run();

    expect(error).toBeUndefined();
    expect(result).toEqual({ reminded: 1, checkedIn: 1 });
    const steps = new Set(vi.mocked(ctx.step.run).mock.calls.map(([id]) => id));
    expect([...steps]).toEqual([
      "find-waiting",
      `remind-${old.id}`,
      "find-stale",
      `check-in-${stale.id}`,
    ]);

    const notes = await listNotifications();
    expect(notes).toEqual([
      expect.objectContaining({
        recipient: "ada@example.com",
        message: expect.stringContaining('"old.pdf"'),
        link: "/admin/inbox",
      }),
      expect.objectContaining({
        recipient: "grace@example.com",
        message: expect.stringContaining('"old.pdf"'),
        link: "/admin/inbox",
      }),
      expect.objectContaining({
        recipient: "team:it",
        message: expect.stringContaining('"Replace the office printer"'),
        link: `/requests/${stale.id}`,
      }),
    ]);
  });

  it("reminds only the finance leads of a large invoice", async () => {
    const large = await waiting("large.pdf", 25);
    await updateItem(large.id, { kind: "invoice", data: { total: 9000 } });
    await query("update inbox set updated_at = now() - interval '25 hours'");
    await giveRole("grace@example.com", "finance-lead", "ada@example.com");

    expect((await run()).result).toEqual({ reminded: 1, checkedIn: 0 });

    expect((await listNotifications()).map((n) => n.recipient)).toEqual([
      "grace@example.com",
    ]);
  });

  it("adds nothing when it runs again the same day", async () => {
    await waiting("old.pdf", 25);
    await request("Replace the office printer", 8);

    await run();
    const first = await listNotifications();
    const { result } = await run();

    expect(result).toEqual({ reminded: 1, checkedIn: 1 });
    expect(first).toHaveLength(3);
    expect(await listNotifications()).toEqual(first);
  });

  it("asks about a request once in 7 days", async () => {
    const stale = await request("Replace the office printer", 20);
    // A fixed date, since the runs below have fixed dates too.
    await query("update requests set created_at = $2 where id = $1", [
      stale.id,
      "2026-11-20T09:00:00Z",
    ]);
    const on = async (date: string) => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(date) });
      try {
        return (await run()).result;
      } finally {
        vi.useRealTimers();
      }
    };

    expect(await on("2026-12-10T09:00:00Z")).toMatchObject({ checkedIn: 1 });
    expect(await on("2026-12-11T09:00:00Z")).toMatchObject({ checkedIn: 0 });
    // A move to another team doesn't make it due sooner.
    await updateRequest(stale.id, { ...stale, team: "people" });
    expect(await on("2026-12-16T09:00:00Z")).toMatchObject({ checkedIn: 0 });
    expect(await on("2026-12-17T09:00:00Z")).toMatchObject({ checkedIn: 1 });

    expect(
      (await listNotifications()).filter(({ recipient }) =>
        recipient.startsWith("team:"),
      ),
    ).toHaveLength(2);
  });

  it("skips what has moved on since the run found it, and uses a request's current team", async () => {
    const decided = await waiting("decided.pdf", 25);
    const closed = await request("Order chairs", 8);
    const moved = await request("Replace the office printer", 8);
    // The lists find-waiting and find-stale saved, before anything changed.
    const steps = [
      {
        id: "find-waiting",
        handler: () => ({
          today: "2026-12-17",
          items: [{ id: decided.id, name: "decided.pdf" }],
        }),
      },
      {
        id: "find-stale",
        handler: () => ({
          today: "2026-12-17",
          requests: [closed, moved].map(({ id, title, team }) => ({
            id,
            title,
            team,
            since: "2026-12-09",
          })),
        }),
      },
    ];
    await updateItem(decided.id, { status: "stored" });
    await updateRequestStatus(closed.id, "done");
    await updateRequest(moved.id, { ...moved, team: "people" });

    const { result, error, ctx } = await new InngestTestEngine({
      function: reminders,
      events: [{ name: "reminders/requested", data: {} }],
      steps,
    }).execute();

    expect(error).toBeUndefined();
    const ran = vi.mocked(ctx.step.run).mock.calls.map(([id]) => id);
    expect(ran).toContain(`remind-${decided.id}`);
    expect(ran).toContain(`check-in-${closed.id}`);
    expect(result).toEqual({ reminded: 0, checkedIn: 1 });
    expect(await listNotifications()).toEqual([
      expect.objectContaining({
        recipient: "team:people",
        link: `/requests/${moved.id}`,
      }),
    ]);
  });

  it("counts no reminder when there are no admins, and still checks in", async () => {
    await waiting("old.pdf", 25);
    const stale = await request("Replace the office printer", 8);
    const admins = config.adminEmails;
    vi.mocked(config).adminEmails = [];
    try {
      const { result, error } = await run();

      expect(error).toBeUndefined();
      expect(result).toEqual({ reminded: 0, checkedIn: 1 });
    } finally {
      vi.mocked(config).adminEmails = admins;
    }
    expect(await listNotifications()).toEqual([
      expect.objectContaining({
        recipient: "team:it",
        link: `/requests/${stale.id}`,
      }),
    ]);
  });

  it("does nothing when nothing is late", async () => {
    await waiting("fresh.pdf", 2);
    await request("Fix the VPN", 2);

    const { result } = await run();

    expect(result).toEqual({ reminded: 0, checkedIn: 0 });
    expect(await listNotifications()).toEqual([]);
  });
});
