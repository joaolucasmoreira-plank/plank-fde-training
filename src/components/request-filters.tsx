import { cn } from "cn";
import Link from "next/link";

import { statusDisplay } from "@/components/request-tags";
import { buttonVariants } from "@/components/ui/button";
import { teamLabels } from "@/lib/customer";
import { filterHref, type Filters } from "@/lib/requests/filter";
import { statuses } from "@/lib/requests/options";
import type { Sort } from "@/lib/requests/sort";

type Option = { label: string; change: Filters; active: boolean };

/** One row of filter links: "All" first, then each option. */
function FilterRow({
  label,
  options,
  filters,
  sort,
}: {
  label: string;
  options: Option[];
  filters: Filters;
  sort: Sort | null;
}) {
  return (
    <nav aria-label={label}>
      <ul className="flex flex-wrap gap-1">
        {options.map((option) => (
          <li key={option.label}>
            <Link
              href={filterHref(option.change, filters, sort)}
              scroll={false}
              aria-current={option.active ? "true" : undefined}
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "hover:translate-y-0",
                option.active && "bg-muted text-foreground",
              )}
            >
              {option.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Links that filter the requests list by team and by status. */
export function RequestFilters({
  filters,
  sort = null,
}: {
  /** The filters already applied to the list. */
  filters: Filters;
  /** The active sort, kept when a filter changes. */
  sort?: Sort | null;
}) {
  const teamOptions: Option[] = [
    { label: "All teams", change: { team: undefined }, active: !filters.team },
    ...Object.entries(teamLabels).map(([team, label]) => ({
      label,
      change: { team },
      active: filters.team === team,
    })),
  ];
  const statusOptions: Option[] = [
    {
      label: "All statuses",
      change: { status: undefined },
      active: !filters.status,
    },
    ...statuses.map((status) => ({
      label: statusDisplay[status].label,
      change: { status },
      active: filters.status === status,
    })),
  ];

  return (
    <div className="flex flex-col gap-2">
      <FilterRow
        label="Filter by team"
        options={teamOptions}
        filters={filters}
        sort={sort}
      />
      <FilterRow
        label="Filter by status"
        options={statusOptions}
        filters={filters}
        sort={sort}
      />
    </div>
  );
}
