"use server";

import { requireUser } from "@/lib/auth";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { minutesToWait, takeRateLimit, ticketLimit } from "@/lib/rate-limit";
import { cancelDraft, sendDraft } from "@/lib/ticket-drafts";

/** What became of a draft, or why it wasn't sent, when it may be tried again. */
export type Decision = {
  error?: string;
  done?: string;
  /** Where what was sent is. */
  link?: string;
};

/**
 * Sends or cancels a draft of the signed-in admin's. The form says only which
 * draft and which button: what is sent is what the server saved.
 */
export async function decideDraft(
  id: string,
  _previous: Decision,
  formData: FormData,
): Promise<Decision> {
  const { email } = await requireUser("/admin/assistant", "admin");
  const decision = formData.get("decision");
  try {
    if (decision === "cancel") {
      return (await cancelDraft(id, email))
        ? {
            done: "Cancelled, but an earlier try may have reached GitHub. Look for it there.",
          }
        : { done: "Cancelled." };
    }
    if (decision !== "send") return { error: "Press Send or Cancel." };
    const limit = await takeRateLimit(ticketLimit, email);
    if (!limit.allowed) {
      return {
        error: `You've sent too many. Try again in ${minutesToWait(limit.retryAfter)}.`,
      };
    }
    const { message, filing } = await sendDraft(id, email);
    return filing ? { done: message, link: filing.link } : { error: message };
  } catch (error) {
    if (!databaseUnavailable(error)) return { error: reasonOf(error) };
    console.error("A ticket's draft couldn't be reached:", reasonOf(error));
    return { error: "The database didn't answer. Try again." };
  }
}
