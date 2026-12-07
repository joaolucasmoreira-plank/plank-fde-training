import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { RequestsTable } from "@/components/requests-table";
import { buttonVariants } from "@/components/ui/button";
import { parseSort, sortRequests } from "@/lib/requests/sort";
import { listRequests } from "@/lib/requests/store";

export const metadata: Metadata = {
  title: "Requests",
  description: "Every request submitted to WorkBot, newest first.",
};

/** Reads the store on every visit, so new requests show up straight away. */
async function RequestsList({
  searchParams,
}: {
  searchParams: PageProps<"/requests">["searchParams"];
}) {
  await connection();
  const sort = parseSort(await searchParams);
  return (
    <RequestsTable requests={sortRequests(listRequests(), sort)} sort={sort} />
  );
}

export default function RequestsPage({ searchParams }: PageProps<"/requests">) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-16">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Requests</h1>
        <Link href="/requests/new" className={buttonVariants()}>
          New request
        </Link>
      </div>

      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <RequestsList searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
