import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { customer } from "@/lib/customer";
import { ForLevel } from "@/components/for-level";
import { RequestFilters } from "@/components/request-filters";
import { RequestsTable } from "@/components/requests-table";
import { buttonVariants } from "@/components/ui/button";
import { requireUser } from "@/lib/auth";
import { atLeast } from "@/lib/levels";
import { filterRequests, parseFilters } from "@/lib/requests/filter";
import { parseSort, sortRequests } from "@/lib/requests/sort";
import { listRequests } from "@/lib/requests/store";

export const metadata: Metadata = {
  title: "Requests",
  description: `Every request submitted to ${customer.assistant}, newest first.`,
};

/** Reads the store on every visit, so new requests show up straight away. */
async function RequestsList({
  searchParams,
}: {
  searchParams: PageProps<"/requests">["searchParams"];
}) {
  const { level } = await requireUser("/requests", "viewer");
  await connection();
  const params = await searchParams;
  const sort = parseSort(params);
  const filters = parseFilters(params);
  const requests = sortRequests(
    filterRequests(await listRequests(), filters),
    sort,
  );
  return (
    <div className="flex flex-col gap-6">
      <RequestFilters filters={filters} sort={sort} />
      <RequestsTable
        requests={requests}
        sort={sort}
        filters={filters}
        canFile={atLeast(level, "agent")}
      />
    </div>
  );
}

export default function RequestsPage({ searchParams }: PageProps<"/requests">) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-16">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Requests</h1>
        <Suspense fallback={null}>
          <ForLevel level="agent">
            <Link href="/requests/new" className={buttonVariants()}>
              New request
            </Link>
          </ForLevel>
        </Suspense>
      </div>

      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <RequestsList searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
