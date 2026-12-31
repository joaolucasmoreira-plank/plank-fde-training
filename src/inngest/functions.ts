import type { InngestFunction } from "inngest";

import { deleteOldData } from "./delete-old-data";
import { documentApproval } from "./document-approval";
import { reconcileTicketsJob } from "./reconcile-tickets";
import { reminders } from "./reminders";
import { syncTicketsJob } from "./sync-tickets";
import { watch } from "./watch";

/** Every function the app serves at /api/inngest. */
export const functions: InngestFunction.Any[] = [
  deleteOldData,
  documentApproval,
  reconcileTicketsJob,
  reminders,
  syncTicketsJob,
  watch,
];
