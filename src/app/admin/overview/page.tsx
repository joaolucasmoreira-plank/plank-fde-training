import type { Metadata } from "next";
import { Suspense } from "react";

import { customer } from "@/lib/customer";
import { AdminOverview } from "@/components/admin-overview";

export const metadata: Metadata = {
  title: "Overview",
  description: `How requests are moving through ${customer.assistant}.`,
};

export default function AdminOverviewPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <AdminOverview />
      </Suspense>
    </>
  );
}
