import { ArrowLeft } from "lucide-react";
import Link from "next/link";

import {
  PriorityBadge,
  StatusBadge,
  TeamBadge,
} from "@/components/request-tags";
import { RequestStatusActions } from "@/components/request-status-actions";
import type { Request } from "@/lib/requests/schema";

/** A fixed locale and time zone, so the server and every reader see the same date. */
const filedOn = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** One request in full: its badges, title, filing date and details. */
export function RequestDetail({ request }: { request: Request }) {
  return (
    <article className="flex flex-col gap-6">
      <Link
        href="/requests"
        className="-ml-1 inline-flex w-fit items-center gap-1.5 rounded-md px-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Requests
      </Link>

      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <TeamBadge team={request.team} />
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

      <RequestStatusActions id={request.id} status={request.status} />
    </article>
  );
}
