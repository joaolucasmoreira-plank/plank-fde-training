import { InngestTestEngine } from "@inngest/test";
import { expect, it, vi } from "vitest";

import { reconcileTicketsJob } from "./reconcile-tickets";

const reconcile = vi.hoisted(() => vi.fn());
const syncTickets = vi.hoisted(() => vi.fn(async () => 0));
vi.mock("@/lib/tickets", () => ({ reconcile, syncTickets }));

const run = () =>
  new InngestTestEngine({ function: reconcileTicketsJob }).execute();

it("runs every night, and retries", () => {
  expect(reconcileTicketsJob.opts).toMatchObject({
    retries: 3,
    triggers: [{ cron: "0 3 * * *" }],
  });
});

it("pulls first, then answers what the reconciliation did", async () => {
  reconcile.mockResolvedValueOnce({ read: 3, gone: 1 });

  expect((await run()).result).toEqual({ reconciled: { read: 3, gone: 1 } });
  expect(syncTickets.mock.invocationCallOrder[0]).toBeLessThan(
    reconcile.mock.invocationCallOrder[0],
  );
});

it("fails the step when it fails, so Inngest retries it", async () => {
  reconcile.mockRejectedValue(new Error("unauthorized"));

  expect((await run()).error).toMatchObject({ message: "unauthorized" });
});
