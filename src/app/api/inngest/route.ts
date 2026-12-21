import { serve } from "inngest/next";

import { inngest } from "@/inngest/client";
import { functions } from "@/inngest/functions";

// The SDK's handler, the one route this repository doesn't write itself
// (src/app/api/AGENTS.md). GET describes the app, PUT syncs it with the
// engine, and POST runs a function's step. On Vercel every call must be
// signed, a sync included: an unsigned PUT can't make the app sync itself.
export const { GET, POST, PUT } = serve({
  client: inngest,
  functions,
  enableUnauthedSync: false,
});
