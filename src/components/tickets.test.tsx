import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Tickets } from "@/components/tickets";
import { query } from "@/lib/db";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("@/lib/ticket-actions", () => ({ syncNow: vi.fn() }));

const requireAdmin = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/auth", () => ({ requireAdmin }));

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
  await query("truncate shared_tickets, syncs");
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Tickets", () => {
  it("checks the visitor is an admin first", async () => {
    requireAdmin.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );

    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(requireAdmin).toHaveBeenLastCalledWith("/admin/tickets");
  });

  it("says so when no ticketing system is connected", async () => {
    ticketSource.mockReturnValueOnce(undefined);

    const markup = await render();

    expect(markup).toContain("No ticketing system is connected");
    expect(markup).not.toContain("Sync now");
  });

  it("offers the first pull", async () => {
    const page = text(await render());

    expect(page).toContain("Sync now");
    expect(page).toContain("Not pulled yet");
    expect(page).toContain("No tickets yet");
  });

  it("lists the tickets, and when they were last pulled", async () => {
    await query(
      `insert into shared_tickets
         (id, source, title, body, state, assignee, labels, link, updated_at)
       values
       ('github#2', 'github', 'Boxes short', '', 'closed', 'ana',
         '["finance", "urgent"]', 'https://github.com/acme/tickets/issues/2',
         '2026-12-28T13:13:17Z'),
       ('github#1', 'github', 'Printer', '', 'open', null, '[]',
         'https://github.com/acme/tickets/issues/1', '2026-12-27T09:05:00Z'),
       ('workbot#1', 'workbot', 'A request', '', 'open', null, '[]',
         '/requests/1', '2026-12-28T14:00:00Z')`,
    );
    await query(
      "insert into syncs values ('acme/tickets', '2026-12-28T13:17:52Z')",
    );

    const markup = await render();
    const page = text(markup);

    expect(page).toContain("Last pulled 13:17:52 UTC");
    expect(page).toContain(
      "#2 Boxes short closed ana finance, urgent 13:13:17 UTC",
    );
    expect(page).toContain("#1 Printer open — 27 Dec, 09:05:00 UTC");
    expect(page).not.toContain("A request");
    expect(page.indexOf("#2")).toBeLessThan(page.indexOf("#1"));
    expect(markup).toContain('href="https://github.com/acme/tickets/issues/2"');
  });
});
