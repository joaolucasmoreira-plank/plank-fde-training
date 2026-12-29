import { cron } from "inngest";

import { config } from "@/lib/config";
import { customer } from "@/lib/customer";
import { notify } from "@/lib/notify";
import { deleteOldPages } from "@/lib/page-cache";
import { traceTotals } from "@/lib/tracing";

import { inngest } from "./client";

/** Too few calls for a share of failures to mean anything. */
const minCalls = 10;

/**
 * The hourly check on the model calls: it tells the customer's alert team when more
 * than 10% of the last hour's calls failed, and when the last 24 hours cost
 * more than `ALERT_DAILY_DOLLARS`. Each message's key holds the UTC hour or
 * day the run found it, so however often it runs, the team gets at most one
 * failure alert an hour and one spend alert a day. It also deletes the web
 * pages kept for over a day.
 */
export const watch = inngest.createFunction(
  { id: "watch", retries: 3, triggers: [cron("0 * * * *")] },
  async ({ step }) => {
    // The time is read inside a step, so a retried run keeps the hour it found.
    const found = await step.run("read-traces", async () => {
      const now = new Date().toISOString();
      const totals = await traceTotals();
      return {
        hour: now.slice(0, 13),
        day: now.slice(0, 10),
        calls: totals.calls,
        errors: totals.errors,
        // A sum of floats can land just above the limit it equals.
        dollars: Number(totals.dollars.toFixed(6)),
      };
    });

    const failing = found.calls >= minCalls && found.errors * 10 > found.calls;
    if (failing) {
      await step.run("alert-failures", () =>
        notify(
          `team:${customer.alertTeam}`,
          `${found.errors} of the last hour's ${found.calls} model calls failed.`,
          "/admin/traces",
          `watch:failures:${found.hour}`,
        ),
      );
    }

    const overspent = found.dollars > config.alertDailyDollars;
    if (overspent) {
      // Down to the fraction of a cent, so $5.001 doesn't read as $5.00.
      const spent = found.dollars.toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 6,
      });
      await step.run("alert-spend", () =>
        notify(
          `team:${customer.alertTeam}`,
          `Model calls cost ${spent} in the last 24 hours, over the limit of $${config.alertDailyDollars}.`,
          "/admin/traces",
          `watch:spend:${found.day}`,
        ),
      );
    }

    // Last, so a failure here never holds back an alert.
    await step.run("delete-old-pages", deleteOldPages);

    return { failing, overspent };
  },
);
