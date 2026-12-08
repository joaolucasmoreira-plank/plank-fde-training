import { statuses } from "./options";
import type { WorkRequest, Status } from "./model";

/** How many requests are in each status, with 0 for a status nobody is in. */
export function countByStatus(
  requests: readonly Pick<WorkRequest, "status">[],
): Record<Status, number> {
  const counts = Object.fromEntries(
    statuses.map((status) => [status, 0]),
  ) as Record<Status, number>;
  for (const { status } of requests) counts[status] += 1;
  return counts;
}
