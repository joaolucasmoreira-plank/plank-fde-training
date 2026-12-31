import { cron } from "inngest";

import { getItem, waitingSince } from "@/lib/inbox";
import { notify } from "@/lib/notify";
import { getRequest, openSince } from "@/lib/requests/store";
import { adminEmails } from "@/lib/people";
import { heldRoles, reviewersOf } from "@/lib/roles";

import { inngest } from "./client";
import { remindersRequested } from "./events";

const day = 24 * 60 * 60 * 1000;

/**
 * The morning reminders, every day at 09:00 UTC and whenever an admin asks:
 * a nudge to the reviewers for each review that has waited more than a day,
 * and a check-in with the team on each open request older than a week that
 * wasn't asked about in the 6 days before. Each message's key holds the day the
 * run found it, so however often it runs, an item gets at most one a day and a
 * request one in 7.
 */
export const reminders = inngest.createFunction(
  {
    id: "reminders",
    retries: 3,
    triggers: [cron("0 9 * * *"), remindersRequested],
  },
  async ({ step }) => {
    // The time is read inside a step, so a retried run keeps the day it found.
    const waiting = await step.run("find-waiting", async () => {
      const now = new Date();
      const items = await waitingSince(new Date(now.getTime() - day));
      return {
        today: now.toISOString().slice(0, 10),
        items: items.map(({ id, name }) => ({ id, name })),
      };
    });

    let reminded = 0;
    for (const item of waiting.items) {
      const sent = await step.run(`remind-${item.id}`, async () => {
        // A decision may have come since find-waiting saved its list.
        const current = await getItem(item.id);
        if (current?.status !== "awaiting_review") return false;
        const admins = await adminEmails();
        const { emails } = reviewersOf(
          current,
          await heldRoles(admins),
          admins,
        );
        for (const reviewer of emails) {
          await notify(
            reviewer,
            `"${item.name}" has waited more than a day for a review.`,
            "/admin/inbox",
            `${item.id}:remind:${waiting.today}:${reviewer}`,
          );
        }
        return emails.length > 0;
      });
      if (sent) reminded++;
    }

    const stale = await step.run("find-stale", async () => {
      const now = new Date();
      const requests = await openSince(now);
      return {
        today: now.toISOString().slice(0, 10),
        requests: requests.map(({ id, title, team, createdAt }) => ({
          id,
          title,
          team,
          since: createdAt.slice(0, 10),
        })),
      };
    });

    let checkedIn = 0;
    for (const { id, since } of stale.requests) {
      const sent = await step.run(`check-in-${id}`, async () => {
        // The request may have been closed, deleted or moved since find-stale.
        const request = await getRequest(id);
        if (request?.status !== "open") return false;
        await notify(
          `team:${request.team}`,
          `"${request.title}" has been open since ${since}. Is it still needed?`,
          `/requests/${id}`,
          `${id}:check-in:${stale.today}`,
        );
        return true;
      });
      if (sent) checkedIn++;
    }

    return { reminded, checkedIn };
  },
);
