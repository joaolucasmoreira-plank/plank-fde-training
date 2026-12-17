import { cron } from "inngest";

import { config } from "@/lib/config";
import { waitingSince } from "@/lib/inbox";
import { notify } from "@/lib/notify";
import { openSince } from "@/lib/requests/store";

import { inngest } from "./client";
import { remindersRequested } from "./events";

const day = 24 * 60 * 60 * 1000;

/**
 * The morning reminders, every day at 09:00 UTC and whenever an admin asks:
 * a nudge to the admins for each review that has waited more than a day,
 * and a check-in with the team on each open request older than a week. Each
 * message's key holds the day the run found it, so however often it runs,
 * an item or a request gets at most one a day.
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

    for (const item of waiting.items) {
      await step.run(`remind-${item.id}`, async () => {
        for (const admin of config.adminEmails) {
          await notify(
            admin,
            `"${item.name}" has waited more than a day for a review.`,
            "/admin/inbox",
            `${item.id}:remind:${waiting.today}:${admin}`,
          );
        }
      });
    }

    const stale = await step.run("find-stale", async () => {
      const now = new Date();
      const requests = await openSince(new Date(now.getTime() - 7 * day));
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

    for (const request of stale.requests) {
      await step.run(`check-in-${request.id}`, async () => {
        await notify(
          `team:${request.team}`,
          `"${request.title}" has been open since ${request.since}. Is it still needed?`,
          `/requests/${request.id}`,
          `${request.id}:check-in:${stale.today}`,
        );
      });
    }

    return {
      reminded: waiting.items.length,
      checkedIn: stale.requests.length,
    };
  },
);
