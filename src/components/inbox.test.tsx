import type { User } from "@/lib/auth";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Inbox } from "@/components/inbox";
import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { receive, updateItem } from "@/lib/inbox";
import { notify } from "@/lib/notify";
import { createRequest } from "@/lib/requests/store";
import { giveRole } from "@/lib/roles";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const refreshing = vi.hoisted(() => vi.fn());
vi.mock("@/components/inbox-controls", async (original) => ({
  ...(await original<typeof import("@/components/inbox-controls")>()),
  InboxRefresh: (props: { running: string }) => {
    refreshing(props.running);
    return null;
  },
}));
vi.mock("@/inngest/client", () => ({ inngest: { send: vi.fn() } }));

const requireAdmin = vi.hoisted(() =>
  vi.fn<(path: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    admin: true,
  })),
);
vi.mock("@/lib/auth", () => ({ requireAdmin }));

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    config: {
      ...actual.config,
      adminEmails: ["ada@example.com", "grace@example.com"],
    },
  };
});

const render = async () => renderToStaticMarkup(await Inbox());

async function item(name: string, change: Parameters<typeof updateItem>[1]) {
  const { id } = await receive({
    name,
    uploader: "ana@example.com",
    mediaType: "application/pdf",
    data: new Uint8Array([37]),
  });
  if (Object.keys(change).length > 0) await updateItem(id, change);
  return id;
}

/** The markup of the table row for the item with this name. */
const row = (markup: string, name: string) =>
  markup
    .split("<tr")
    .find((part) => part.includes(`>${name}<`))
    ?.split("</tr>")[0];

beforeEach(async () => {
  await asOwner("truncate requests, inbox, notifications, roles cascade");
});

describe("Inbox", () => {
  describe("refresh", () => {
    const running = async () => {
      refreshing.mockClear();
      await render();
      return refreshing.mock.lastCall![0] as string;
    };

    it("is empty with nothing running, or only a document waiting for a review", async () => {
      expect(await running()).toBe("");
      await item("waiting.pdf", { status: "awaiting_review" });
      expect(await running()).toBe("");
    });

    it("changes with a new running item and with a running item's status", async () => {
      const first = await item("first.pdf", {});
      const one = await running();
      expect(one).toContain(first);
      await item("second.pdf", {});
      const two = await running();
      expect(two).not.toBe(one);
      await updateItem(first, { status: "extracted" });
      expect(await running()).not.toBe(two);
    });

    it("doesn't change with the order of the running items", async () => {
      const a = await item("a.pdf", {});
      const b = await item("b.pdf", { status: "extracted" });
      const before = await running();
      await updateItem(a, { status: "extracted" });
      await updateItem(b, { status: "received" });
      await updateItem(a, { status: "received" });
      await updateItem(b, { status: "extracted" });
      expect(await running()).toBe(before);
    });
  });

  it("checks the visitor is an admin before reading the inbox", async () => {
    requireAdmin.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );
    await item("private.pdf", {});

    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(requireAdmin).toHaveBeenLastCalledWith("/admin/inbox");
  });

  it("says so when nothing has been uploaded or sent", async () => {
    const markup = await render();

    expect(markup).toContain("Upload documents");
    expect(markup).toContain("No documents yet");
    expect(markup).toContain("Nothing in the outbox yet.");
    expect(markup).toContain("Run the reminders now");
  });

  it("shows each document's kind, status and fields to check, with review buttons and links where they apply", async () => {
    const filed = await createRequest({
      title: "Pay Acme",
      details: "Invoice INV-1",
      team: "finance",
    });
    await item("received.pdf", {});
    await item("waiting.pdf", {
      status: "awaiting_review",
      kind: "invoice",
      data: { total: 9000, dueDate: null },
      review: ["total", "dueDate"],
    });
    await item("filed.pdf", {
      status: "stored",
      kind: "email",
      requestId: filed.id,
    });
    await item("recipe.pdf", { status: "rejected" });

    const markup = await render();

    expect(row(markup, "received.pdf")).toContain("Received");
    const waiting = row(markup, "waiting.pdf")!;
    expect(waiting).toContain("Invoice");
    expect(waiting).toContain("Needs review");
    expect(waiting).toContain("Total:</span> 9,000");
    expect(waiting).toContain("Over 5,000, so the finance lead should");
    expect(waiting).toContain("Due date:</span> Not given");
    expect(waiting).toContain(">Approve<");
    expect(waiting).toContain(">Reject<");
    const stored = markup
      .split("<tr")
      .find((part) => part.includes("filed.pdf"))!;
    expect(stored).toContain(`href="/requests/${filed.id}"`);
    expect(stored).toContain("Email");
    expect(stored).toContain("Filed");
    expect(stored).not.toContain("Approve");
    expect(row(markup, "recipe.pdf")).toContain("Rejected");
    expect(markup.match(/>Approve</g)).toHaveLength(1);
  });

  it("shows a large invoice's buttons only to a finance lead", async () => {
    for (const [name, total] of [
      ["large.pdf", 9000],
      ["small.pdf", 100],
    ] as const) {
      await item(name, {
        status: "awaiting_review",
        kind: "invoice",
        data: { total },
        review: ["total"],
      });
    }
    await giveRole("grace@example.com", "finance-lead", "ada@example.com");

    const other = await render();
    expect(row(other, "large.pdf")).toContain("Waiting for the finance lead");
    expect(row(other, "large.pdf")).not.toContain(">Approve<");
    expect(row(other, "small.pdf")).toContain(">Approve<");

    await giveRole("ada@example.com", "finance-lead", "ada@example.com");
    const lead = row(await render(), "large.pdf");
    expect(lead).toContain(">Approve<");
    expect(lead).not.toContain("Waiting for");
  });

  describe("times", () => {
    afterEach(() => vi.useRealTimers());

    async function timed(name: string, updatedAt: string) {
      const id = await item(name, {});
      await query("update inbox set updated_at = $2 where id = $1", [
        id,
        updatedAt,
      ]);
    }

    it("shows the day only for a time that isn't from today, in UTC", async () => {
      await timed("today.pdf", "2026-12-21T09:15:00Z");
      await timed("yesterday.pdf", "2026-12-20T09:15:00Z");
      await timed("midnight.pdf", "2026-12-20T23:59:00Z");
      await timed("old.pdf", "2026-12-19T09:15:00Z");
      vi.useFakeTimers({
        toFake: ["Date"],
        now: new Date("2026-12-21T00:30:00Z"),
      });

      const markup = await render();

      const today = row(markup, "today.pdf")!;
      expect(today).toContain(">09:15 UTC<");
      expect(today).toContain('title="2026-12-21T09:15:00.000Z"');
      const yesterday = row(markup, "yesterday.pdf")!;
      expect(yesterday).toContain(">20 Dec, 09:15 UTC<");
      expect(yesterday).toContain('title="2026-12-20T09:15:00.000Z"');
      const midnight = row(markup, "midnight.pdf")!;
      expect(midnight).toContain(">20 Dec, 23:59 UTC<");
      expect(midnight).toContain('title="2026-12-20T23:59:00.000Z"');
      expect(row(markup, "old.pdf")).toContain(">19 Dec, 09:15 UTC<");
    });

    it("follows the same rule in the outbox", async () => {
      await notify("team:it", "Today note", "/requests/a");
      await notify("team:it", "Old note", "/requests/b");
      await query(
        "update notifications set created_at = '2026-12-20T23:59:00Z' where message = 'Old note'",
      );
      await query(
        "update notifications set created_at = '2026-12-21T09:15:00Z' where message = 'Today note'",
      );
      vi.useFakeTimers({
        toFake: ["Date"],
        now: new Date("2026-12-21T12:00:00Z"),
      });

      const markup = await render();

      expect(markup).toContain(">09:15 UTC<");
      expect(markup).toContain('title="2026-12-21T09:15:00.000Z"');
      expect(markup).toContain(">20 Dec, 23:59 UTC<");
      expect(markup).toContain('title="2026-12-20T23:59:00.000Z"');
    });
  });

  it("lists the outbox with each message's recipient and link", async () => {
    await notify(
      "team:it",
      '"Fix the VPN" has been open since 2026-12-01.',
      "/requests/x",
    );

    const markup = await render();

    expect(markup).toContain("team:it");
    expect(markup).toMatch(/href="\/requests\/x"[^>]*>&quot;Fix the VPN&quot;/);
    expect(markup).not.toContain("Nothing in the outbox yet.");
  });
});
