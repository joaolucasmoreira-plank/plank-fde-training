import type { Metadata } from "next";
import { Suspense } from "react";

import { Tickets } from "@/components/tickets";

export const metadata: Metadata = {
  title: "Tickets",
  description: "WorkBot's copy of the ticketing system's tickets.",
};

export default function AdminTicketsPage() {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Tickets</h1>
        <p className="text-muted-foreground">
          The ticketing system&apos;s issues in one shape, pulled every hour.
        </p>
      </div>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Tickets />
      </Suspense>
    </>
  );
}
