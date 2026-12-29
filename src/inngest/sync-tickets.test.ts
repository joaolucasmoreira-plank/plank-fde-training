import { InngestTestEngine } from "@inngest/test";
import { expect, it, vi } from "vitest";

import { syncTicketsJob } from "./sync-tickets";

const syncTickets = vi.hoisted(() => vi.fn<() => Promise<number | null>>());
const mapRequests = vi.hoisted(() => vi.fn(async () => {}));
const mapContacts = vi.hoisted(() => vi.fn(async () => {}));
const applyRules = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/tickets", () => ({
  syncTickets,
  mapRequests,
  mapContacts,
  applyRules,
}));

const run = () =>
  new InngestTestEngine({
    function: syncTicketsJob,
    events: [{ name: "tickets/sync.requested", data: {} }],
  }).execute();

it("runs every hour and on its event, and retries", () => {
  expect(syncTicketsJob.opts).toMatchObject({
    retries: 3,
    triggers: [
      { cron: "0 * * * *" },
      expect.objectContaining({ event: "tickets/sync.requested" }),
    ],
  });
});

it("pulls the tickets, maps the requests and contacts, and applies the rules", async () => {
  syncTickets.mockResolvedValueOnce(3);

  expect((await run()).result).toEqual({ pulled: 3 });
  expect(mapRequests).toHaveBeenCalledOnce();
  expect(mapContacts).toHaveBeenCalledOnce();
  expect(applyRules).toHaveBeenCalledOnce();
});

it("still does the rest without a ticketing system", async () => {
  vi.clearAllMocks();
  syncTickets.mockResolvedValueOnce(null);

  const { result, error } = await run();

  expect(error).toBeUndefined();
  expect(result).toEqual({ pulled: null });
  expect(mapRequests).toHaveBeenCalledOnce();
  expect(mapContacts).toHaveBeenCalledOnce();
  expect(applyRules).toHaveBeenCalledOnce();
});

it("fails the step when the pull fails, so Inngest retries it, after the rest", async () => {
  vi.clearAllMocks();
  syncTickets.mockRejectedValue(new Error("unauthorized"));

  expect((await run()).error).toMatchObject({ message: "unauthorized" });
  expect(applyRules).toHaveBeenCalled();
});
