import type { Metadata } from "next";
import { Suspense } from "react";

import { customer } from "@/lib/customer";
import { Traces } from "@/components/traces";

export const metadata: Metadata = {
  title: "Traces",
  description: `What ${customer.assistant}'s model calls cost, and how they went.`,
};

export default function AdminTracesPage() {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Traces</h1>
        <p className="text-muted-foreground">
          Every model call of the last 24 hours: what it cost, how long it took,
          whether it failed, and for whom.
        </p>
      </div>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Traces />
      </Suspense>
    </>
  );
}
