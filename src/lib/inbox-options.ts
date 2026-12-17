// An inbox item's statuses, free of Zod and server code, so the schema
// (src/lib/schema.ts) can import them when Node runs it outside Next.js.

/**
 * Where a document is in the document-approval workflow: received, read
 * (extracted), waiting for a reviewer, filed as a request (stored), refused
 * by WorkBot or a reviewer (rejected), left unreviewed for 3 days (expired),
 * or stopped by an error (failed).
 */
export const inboxStatuses = [
  "received",
  "extracted",
  "awaiting_review",
  "stored",
  "rejected",
  "expired",
  "failed",
] as const;

export type InboxStatus = (typeof inboxStatuses)[number];
