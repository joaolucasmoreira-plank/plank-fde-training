import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Tickets } from "@/components/tickets";
import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("@/lib/ticket-actions", () => ({
  syncNow: vi.fn(),
  reconcileNow: vi.fn(),
}));

const requireUser = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/auth", () => ({ requireUser }));

const ticketSource = vi.hoisted(() =>
  vi.fn<() => string | undefined>(() => "acme/tickets"),
);
vi.mock("@/lib/tickets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tickets")>()),
  ticketSource,
}));

const render = async () => renderToStaticMarkup(await Tickets());
/** The page's text, with the tags out. */
const text = (markup: string) =>
  markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-12-28T15:00:00Z"), toFake: ["Date"] });
  await asOwner(
    "truncate shared_tickets, contacts, syncs, ticket_log, page_reads",
  );
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Tickets", () => {
  it("checks the visitor is an admin first", async () => {
    requireUser.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );

    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(requireUser).toHaveBeenLastCalledWith("/admin/tickets", "admin");
  });

  it("says so when no ticketing system is connected, and still syncs", async () => {
    ticketSource.mockReturnValueOnce(undefined);
    await query(
      `insert into shared_tickets
         (id, source, title, body, state, link, updated_at)
       values ('workbot#1', 'workbot', 'A request', '', 'open', '/requests/1', now())`,
    );

    const markup = await render();

    expect(markup).toContain("No ticketing system is connected");
    expect(markup).toContain("A request");
    expect(markup).toContain("Sync now");
    expect(markup).not.toContain("Reconcile now");
  });

  it("offers the first pull", async () => {
    const page = text(await render());

    expect(page).toContain("Sync now");
    expect(page).toContain("Not pulled yet");
    expect(page).toContain("Reconcile now");
    expect(page).toContain("No tickets yet");
    expect(page).toContain("0 tickets 0 contacts");
    expect(page).toContain("— Nothing logged in 7 days");
    expect(page).toContain("— Hasn&#x27;t run in the last day");
    expect(page).toContain("Page cache — No pages read in 24 hours");
  });

  it("shows how often a kept page was used, and how old it was", async () => {
    await query(
      `insert into page_reads (outcome, age) values
         ('miss', null), ('hit', 60), ('hit', 720), ('stale', 7200)`,
    );
    expect(text(await render())).toContain(
      "Page cache 50% hits 4 reads, 1 stale, median age 12 min, in 24 hours",
    );
  });

  it("lists the tickets, and when they were last pulled", async () => {
    await query(
      `insert into shared_tickets
         (id, source, title, body, state, assignee, labels, link, updated_at, team, changes)
       values
       ('github#2', 'github', 'Boxes short', '', 'closed', 'ana',
         '["finance", "urgent"]', 'https://github.com/acme/tickets/issues/2',
         '2026-12-28T13:13:17Z', 'finance',
         '[{"rule": "team-from-label", "field": "team", "before": null, "after": "finance"}]'),
       ('github#1', 'github', 'Printer', '', 'open', null, '[]',
         'https://github.com/acme/tickets/issues/1', '2026-12-27T09:05:00Z', null, '[]'),
       ('workbot#1', 'workbot', 'A request', '', 'open', null, '[]',
         '/requests/1', '2026-12-28T14:00:00Z', 'finance', '[]')`,
    );
    await query(
      "insert into syncs values ('acme/tickets', '2026-12-28T13:17:52Z')",
    );

    const markup = await render();
    const page = text(markup);

    expect(page).toContain("Last pulled 13:17:52 UTC");
    expect(page).toContain(
      "#2 Boxes short finance closed ana finance, urgent team-from-label 13:13 UTC",
    );
    expect(page).toContain("#1 Printer — open — — — 27 Dec, 09:05 UTC");
    expect(page).toContain("request A request finance open — — — 14:00 UTC");
    expect(page).toContain("3 tickets");
    expect(markup).toContain('href="/requests/1"');
    expect(page.indexOf("#2")).toBeLessThan(page.indexOf("#1"));
    expect(markup).toContain('href="https://github.com/acme/tickets/issues/2"');
  });

  it("lists the contacts by name, and where each was seen", async () => {
    await query(
      `insert into contacts (id, source, name, company, email, phone, original, changes) values
         ('github#rui', 'github', 'rui', null, null, null, '{"login": "rui"}', '[]'),
         ('document#a@acme.example', 'document', 'Ana', 'Acme', 'a@acme.example',
           '+12095550147', '{"kind": "email"}', '[{"field": "company"}]')`,
    );

    const page = text(await render());

    expect(page).toContain("Name Company Email Phone Seen in");
    expect(page).toContain(
      "Ana Acme (a guess) a@acme.example +12095550147 An email rui — — — GitHub",
    );
  });

  it("shows the median lags and what the reconciliation found", async () => {
    vi.useRealTimers();
    await query(
      `insert into ticket_log (ticket, via, event, lag) values
         ('github#1', 'webhook', 'saved', 2), ('github#1', 'pull', 'saved', 2400),
         ('github#1', 'reconciliation', 'missed', 9)`,
    );

    const page = text(await render());

    expect(page).toContain("2 s 40 min by pull, in 7 days");
    expect(page).toContain("1 missed 0 gone, in the last day");
  });

  it("tells a reconciliation that found nothing from none", async () => {
    vi.useRealTimers();
    await query(
      "insert into syncs (source, pulled_at, reconciled_at) values ('acme/tickets', now(), now())",
    );

    expect(text(await render())).toContain("0 missed 0 gone, in the last day");
  });
});
