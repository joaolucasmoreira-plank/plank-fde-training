import "server-only";

import { cookies } from "next/headers";

import { isVisitorId, VISITOR_COOKIE } from "@/lib/visitor-cookie";

/**
 * The visitor id of the request being served: the browser this visit comes
 * from, which analytics follows through the intake funnel. Undefined without
 * the cookie, as for an API call (src/proxy.ts sets it on pages only), or
 * when it doesn't hold an id. It names a browser, not a person: who is asking
 * is askerId() (src/lib/asker.ts).
 */
export async function visitorId(): Promise<string | undefined> {
  const value = (await cookies()).get(VISITOR_COOKIE)?.value;
  return isVisitorId(value) ? value : undefined;
}
