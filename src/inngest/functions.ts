import type { InngestFunction } from "inngest";

import { documentApproval } from "./document-approval";
import { reminders } from "./reminders";
import { watch } from "./watch";

/** Every function the app serves at /api/inngest. */
export const functions: InngestFunction.Any[] = [
  documentApproval,
  reminders,
  watch,
];
