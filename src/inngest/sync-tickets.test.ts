import { InngestTestEngine } from "@inngest/test";
import { expect, it, vi } from "vitest";

import { syncTicketsJob } from "./sync-tickets";

const syncTickets = vi.hoisted(() => vi.fn<() => Promise<number | null>>());
vi.mock("@/lib/tickets", () => ({ syncTickets }));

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

it("pulls the tickets", async () => {
  syncTickets.mockResolvedValueOnce(3);

  expect((await run()).result).toEqual({ pulled: 3 });
});

it("does nothing without a ticketing system", async () => {
  syncTickets.mockResolvedValueOnce(null);

  const { result, error } = await run();

  expect(error).toBeUndefined();
  expect(result).toEqual({ pulled: null });
});

it("fails the step when the pull fails, so Inngest retries it", async () => {
  syncTickets.mockRejectedValue(new Error("unauthorized"));

  expect((await run()).error).toMatchObject({ message: "unauthorized" });
});
