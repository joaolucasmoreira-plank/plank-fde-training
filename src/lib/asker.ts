import "server-only";

import { currentUser } from "@/lib/auth";

/**
 * Who is asking: the signed-in person's email, in lowercase, or undefined
 * when no one is signed in. What WorkBot keeps about a person is filed under
 * it, the way the rate limits count by it. A caller without one gets no
 * memory, read or kept: one shared bucket for everyone signed out would mix
 * strangers' facts. The visitor cookie (src/lib/visitor.ts) isn't a person:
 * one person has a different one in each browser.
 */
export async function askerId(): Promise<string | undefined> {
  return (await currentUser())?.email;
}
