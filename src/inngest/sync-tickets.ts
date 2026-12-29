import { cron } from "inngest";

import {
  applyRules,
  mapContacts,
  mapRequests,
  syncTickets,
} from "@/lib/tickets";

import { inngest } from "./client";
import { ticketSyncRequested } from "./events";

/**
 * Every hour, and on `tickets/sync.requested`, maps every request and every
 * document's contact again, applies the rules to what is saved, then pulls what changed in the customer's tickets.
 * The run answers how many tickets it pulled, or null when no ticketing
 * system is connected; the first 3 steps run either way. It runs on the hour, when `watch` has already woken the database,
 * so it adds almost no compute time on Neon.
 */
export const syncTicketsJob = inngest.createFunction(
  {
    id: "sync-tickets",
    retries: 3,
    triggers: [cron("0 * * * *"), ticketSyncRequested],
  },
  async ({ step }) => {
    // First what doesn't need GitHub, so it runs even while GitHub is down.
    await step.run("map-requests", mapRequests);
    await step.run("map-contacts", mapContacts);
    await step.run("apply-rules", applyRules);
    return { pulled: await step.run("pull", syncTickets) };
  },
);
