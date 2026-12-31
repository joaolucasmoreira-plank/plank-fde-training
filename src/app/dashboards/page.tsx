import type { Metadata } from "next";
import { Suspense } from "react";

import { customer } from "@/lib/customer";
import { Generator } from "@/components/generator";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = {
  title: "Dashboards",
  description: `Describe a dashboard, a form or a timeline, and ${customer.assistant} builds it from the live request data.`,
};

/** The generator, once the person is signed in. */
async function SignedInGenerator() {
  await requireUser("/dashboards", "agent");
  return <Generator assistant={customer.assistant} />;
}

export default function DashboardsPage() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-6 py-16">
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Dashboards</h1>
        <p className="text-muted-foreground">
          Describe a dashboard, a form or a timeline, and {customer.assistant}{" "}
          builds it from the live request data.
        </p>
      </header>
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <SignedInGenerator />
      </Suspense>
    </main>
  );
}
