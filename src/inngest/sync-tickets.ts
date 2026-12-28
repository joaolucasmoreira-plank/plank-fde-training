import { cron } from "inngest";

import { syncTickets } from "@/lib/tickets";

import { inngest } from "./client";
import { ticketSyncRequested } from "./events";

/**
 * Pulls the customer's tickets into our copy every hour, and on
 * `tickets/sync.requested`. A retry continues from the last page saved. The run
 * answers how many tickets it pulled, or null when no ticketing system is
 * connected. It runs on the hour, when `watch` has already woken the database,
 * so it adds almost no compute time on Neon.
 */
export const syncTicketsJob = inngest.createFunction(
  {
    id: "sync-tickets",
    retries: 3,
    triggers: [cron("0 * * * *"), ticketSyncRequested],
  },
  async ({ step }) => ({ pulled: await step.run("pull", syncTickets) }),
);
