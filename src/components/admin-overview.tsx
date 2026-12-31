import Link from "next/link";
import { connection } from "next/server";

import { statusDisplay } from "@/components/request-tags";
import { RequestsTable } from "@/components/requests-table";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { requireUser } from "@/lib/auth";
import { statuses } from "@/lib/requests/options";
import { countByStatus } from "@/lib/requests/stats";
import { listRequests } from "@/lib/requests/store";

/** How many of the newest requests the overview lists. */
export const LATEST_COUNT = 5;

/**
 * A card per status with its count, then the newest requests. Reads the
 * store on every visit, so it always reflects the current requests. Admins
 * only: anyone else goes to sign in, or gets the not-found page.
 */
export async function AdminOverview() {
  await requireUser("/admin/overview", "admin");
  await connection();
  const requests = await listRequests();
  const counts = countByStatus(requests);

  return (
    <>
      <dl className="grid gap-4 sm:grid-cols-3">
        {statuses.map((status) => (
          <Card
            key={status}
            data-status={status}
            className="gap-1 px-(--card-spacing)"
          >
            <dt className="text-sm text-muted-foreground">
              {statusDisplay[status].label}
            </dt>
            <dd className="text-3xl font-semibold tabular-nums">
              {counts[status]}
            </dd>
          </Card>
        ))}
      </dl>

      <section
        aria-labelledby="latest-requests"
        className="flex flex-col gap-3"
      >
        <div className="flex items-center justify-between gap-4">
          <h2
            id="latest-requests"
            className="text-sm font-medium text-muted-foreground"
          >
            Latest requests
          </h2>
          <Link
            href="/requests"
            className={buttonVariants({ variant: "ghost" })}
          >
            All requests
          </Link>
        </div>
        <RequestsTable
          canFile
          requests={requests.slice(0, LATEST_COUNT)}
          sortable={false}
        />
      </section>
    </>
  );
}
