import type { Metadata } from "next";
import { Suspense } from "react";

import { customer } from "@/lib/customer";
import { Tickets } from "@/components/tickets";

export const metadata: Metadata = {
  title: "Tickets",
  description: `The ticketing system's tickets and ${customer.assistant}'s requests, and how far behind the copy is.`,
};

export default function AdminTicketsPage() {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Tickets</h1>
        <p className="text-muted-foreground">
          Tickets and contacts in one shape, wherever they live: pushed by
          webhook, pulled every hour, and read again every night.
        </p>
      </div>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Tickets />
      </Suspense>
    </>
  );
}
