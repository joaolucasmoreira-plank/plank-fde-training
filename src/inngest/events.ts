import { eventType } from "inngest";
import { z } from "zod";

/**
 * A document waiting to be filed. It carries the stored document's id, not the
 * document: a file is too big for an event.
 */
export const documentReceived = eventType("document/received", {
  schema: z.object({
    itemId: z.uuid(),
    name: z.string().trim().min(1).max(255),
  }),
});

/**
 * A reviewer's decision on a doubtful document, with the fields they
 * corrected, by name. The waiting workflow matches it by `itemId`.
 */
export const documentReviewed = eventType("document/reviewed", {
  schema: z.object({
    itemId: z.uuid(),
    decision: z.enum(["approve", "reject"]),
    corrections: z.record(z.string().min(1), z.json()),
  }),
});

/** Pulls the customer's tickets now. */
export const ticketSyncRequested = eventType("tickets/sync.requested", {
  schema: z.object({}).strict(),
});

/** Starts the morning reminders. */
export const remindersRequested = eventType("reminders/requested", {
  schema: z.object({}).strict(),
});
