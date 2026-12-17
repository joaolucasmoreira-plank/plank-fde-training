import type { InngestFunction } from "inngest";

import { documentApproval } from "./document-approval";
import { reminders } from "./reminders";

/** Every function the app serves at /api/inngest. */
export const functions: InngestFunction.Any[] = [documentApproval, reminders];
