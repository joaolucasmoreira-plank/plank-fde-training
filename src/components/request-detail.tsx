import { ArrowLeft, Pencil } from "lucide-react";
import Link from "next/link";

import { DeleteRequest } from "@/components/delete-request";
import {
  PriorityBadge,
  StatusBadge,
  TeamBadge,
} from "@/components/request-tags";
import { RequestStatusActions } from "@/components/request-status-actions";
import { teamLabels } from "@/lib/customer";
import type { WorkRequest } from "@/lib/requests/model";

/** A fixed locale and time zone, so the server and every reader see the same date. */
const filedOn = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** A text link in the muted style of the row above the badges. */
const quietLink =
  "inline-flex w-fit items-center gap-1.5 rounded-md px-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none";

/**
 * One request in full: its badges, title, filing date and details, with the
 * buttons that change it for those who may.
 */
export function RequestDetail({
  request,
  canChange,
}: {
  request: WorkRequest;
  canChange: boolean;
}) {
  return (
    <article className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-4">
        <Link href="/requests" className={`-ml-1 ${quietLink}`}>
          <ArrowLeft aria-hidden className="size-4" />
          Requests
        </Link>
        {canChange && (
          <div className="flex items-center gap-6">
            <Link href={`/requests/${request.id}/edit`} className={quietLink}>
              <Pencil aria-hidden className="size-4 text-foreground" />
              Edit
            </Link>
            <DeleteRequest id={request.id} title={request.title} />
          </div>
        )}
      </div>

      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <TeamBadge team={request.team} label={teamLabels[request.team]} />
          <PriorityBadge priority={request.priority} />
          <StatusBadge status={request.status} />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight break-words">
          {request.title}
        </h1>
        <p className="text-sm text-muted-foreground">
          Filed{" "}
          <time dateTime={request.createdAt}>
            {filedOn.format(new Date(request.createdAt))}
          </time>
        </p>
      </header>

      <p className="break-words whitespace-pre-line">{request.details}</p>

      {canChange && (
        <RequestStatusActions id={request.id} status={request.status} />
      )}
    </article>
  );
}
