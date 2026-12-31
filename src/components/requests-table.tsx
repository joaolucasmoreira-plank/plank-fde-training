import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import Link from "next/link";

import {
  PriorityBadge,
  StatusBadge,
  TeamBadge,
} from "@/components/request-tags";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { teamLabels } from "@/lib/customer";
import { filterHref, isFiltered, type Filters } from "@/lib/requests/filter";
import type { WorkRequest } from "@/lib/requests/model";
import { sortHref, type Sort, type SortKey } from "@/lib/requests/sort";

const columns: { key: SortKey; label: string }[] = [
  { key: "title", label: "Request" },
  { key: "team", label: "Team" },
  { key: "priority", label: "Priority" },
  { key: "status", label: "Status" },
];

/** A heading that sorts by its column, and reverses it when already active. */
function SortableHead({
  column,
  sort,
  filters,
}: {
  column: (typeof columns)[number];
  sort: Sort | null;
  filters: Filters;
}) {
  const active = sort?.key === column.key ? sort.dir : null;
  const Icon =
    active === "asc" ? ArrowUp : active === "desc" ? ArrowDown : ArrowUpDown;
  return (
    <TableHead
      aria-sort={
        active === "asc"
          ? "ascending"
          : active === "desc"
            ? "descending"
            : undefined
      }
    >
      <Link
        href={sortHref(column.key, sort, filters)}
        scroll={false}
        className="-ml-2 inline-flex h-8 items-center gap-1.5 rounded-md px-2 transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        {column.label}
        <Icon
          aria-hidden
          className={active ? "size-3.5" : "size-3.5 text-muted-foreground/60"}
        />
      </Link>
    </TableHead>
  );
}

/** Every request in a table, or a prompt to submit the first one. */
export function RequestsTable({
  requests,
  sort = null,
  sortable = true,
  filters = {},
  canFile,
}: {
  requests: WorkRequest[];
  /** The active sort, already applied to `requests`. Null is newest first. */
  sort?: Sort | null;
  /** Whether the headings link to sort by their column. */
  sortable?: boolean;
  /** The filters already applied to `requests`. Sort links keep them. */
  filters?: Filters;
  /** Whether the reader may file a request, so an empty table links to the form. */
  canFile: boolean;
}) {
  if (requests.length === 0 && isFiltered(filters)) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-lg border border-dashed px-6 py-12 text-center">
        <div className="flex flex-col gap-1">
          <p className="font-medium">No matching requests</p>
          <p className="text-sm text-muted-foreground">
            No request matches these filters.
          </p>
        </div>
        <Link
          href={filterHref(
            { team: undefined, status: undefined },
            filters,
            sort,
          )}
          className={buttonVariants({ variant: "outline" })}
        >
          Clear filters
        </Link>
      </div>
    );
  }

  if (requests.length === 0) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-lg border border-dashed px-6 py-12 text-center">
        <div className="flex flex-col gap-1">
          <p className="font-medium">No requests yet</p>
          <p className="text-sm text-muted-foreground">
            Submitted requests show up here.
          </p>
        </div>
        {canFile && (
          <Link
            href="/requests/new"
            className={buttonVariants({ variant: "outline" })}
          >
            New request
          </Link>
        )}
      </div>
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          {columns.map((column) =>
            sortable ? (
              <SortableHead
                key={column.key}
                column={column}
                sort={sort}
                filters={filters}
              />
            ) : (
              <TableHead key={column.key}>{column.label}</TableHead>
            ),
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {requests.map((request) => (
          <TableRow key={request.id}>
            <TableCell className="min-w-48 font-medium whitespace-normal">
              <Link
                href={`/requests/${request.id}`}
                className="rounded-sm underline-offset-4 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                {request.title}
              </Link>
            </TableCell>
            <TableCell>
              <TeamBadge team={request.team} label={teamLabels[request.team]} />
            </TableCell>
            <TableCell>
              <PriorityBadge priority={request.priority} />
            </TableCell>
            <TableCell>
              <StatusBadge status={request.status} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
