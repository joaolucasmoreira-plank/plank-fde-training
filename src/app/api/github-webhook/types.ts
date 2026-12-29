import { z } from "zod";

import { Issue } from "@/lib/tickets";

/** Which repository a delivery is about. Any other fields are ignored. */
export const Delivery = z.object({
  repository: z.object({ full_name: z.string() }),
});

/** What GitHub sends when something happens to an issue. */
export const PostGithubWebhookRequest = z.object({
  action: z.string().min(1),
  issue: Issue,
});
export type PostGithubWebhookRequest = z.infer<typeof PostGithubWebhookRequest>;

/** The change is in the copy, or the copy already had it. */
export const PostGithubWebhookResponse = z.object({ ok: z.literal(true) });
export type PostGithubWebhookResponse = z.infer<
  typeof PostGithubWebhookResponse
>;

/** A wrong signature (401), a body that is too large (413), or a webhook or database that isn't there (503). */
export const RejectedGithubWebhookResponse = z.object({ error: z.string() });
export type RejectedGithubWebhookResponse = z.infer<
  typeof RejectedGithubWebhookResponse
>;
