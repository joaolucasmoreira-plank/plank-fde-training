import { cron, NonRetriableError } from "inngest";

import { deleteOld, oldData, type OldData } from "@/lib/retention";

import { inngest } from "./client";

/**
 * Deletes what has been kept for its time at 4:00 UTC each night, one step
 * for each kind of data, and answers how many of each it deleted. A kind that
 * fails doesn't hold back the others, but the run then fails and names it.
 */
export const deleteOldData = inngest.createFunction(
  { id: "delete-old-data", retries: 3, triggers: [cron("0 4 * * *")] },
  async ({ step }) => {
    const deleted: Partial<Record<OldData, number>> = {};
    const failed: OldData[] = [];
    for (const kind of oldData) {
      try {
        deleted[kind] = await step.run(`delete-${kind}`, () => deleteOld(kind));
      } catch {
        // Its retries are used up, and the step shows the error.
        failed.push(kind);
      }
    }
    if (failed.length > 0) {
      throw new NonRetriableError(
        `Couldn't delete the old ${failed.join(", ")}. Deleted: ${JSON.stringify(deleted)}`,
      );
    }
    return deleted;
  },
);
