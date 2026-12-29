import { cron } from "inngest";

import { reconcile, syncTickets } from "@/lib/tickets";

import { inngest } from "./client";

/**
 * Reads every ticket at 3:00 UTC each night, to fix what the webhook and the
 * hourly pull missed and drop what GitHub no longer has. The run answers how many it read
 * and dropped, or null when no ticketing system is connected.
 */
export const reconcileTicketsJob = inngest.createFunction(
  {
    id: "reconcile-tickets",
    retries: 3,
    triggers: [cron("0 3 * * *")],
  },
  async ({ step }) => {
    // First what a pull would find, so only what a pull can't is missed.
    await step.run("pull", syncTickets);
    return { reconciled: await step.run("reconcile", reconcile) };
  },
);
