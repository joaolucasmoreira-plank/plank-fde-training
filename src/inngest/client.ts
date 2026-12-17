import { Inngest } from "inngest";

import { config } from "@/lib/config";

/**
 * WorkBot's Inngest client. Off Vercel it runs in development mode, against
 * the dev server `pnpm inngest` starts, whatever keys `.env.local` holds. On
 * Vercel it runs in cloud mode, where the serve route checks each call's
 * signature, and refuses every call when INNGEST_SIGNING_KEY is missing.
 */
export const inngest = new Inngest({
  id: "workbot",
  eventKey: config.inngest.eventKey,
  signingKey: config.inngest.signingKey,
  isDev: config.environment === "development",
});
