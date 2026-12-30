import type { Metadata } from "next";
import { Suspense } from "react";

import { customer } from "@/lib/customer";
import { Evals } from "@/components/evals";

export const metadata: Metadata = {
  title: "Evals",
  description: `How ${customer.assistant} scored in each recorded eval.`,
};

export default function AdminEvalsPage() {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Evals</h1>
        <p className="text-muted-foreground">
          Every recorded run of the 3 evals, the fallbacks of the last day, the
          framework comparison and what the fleet did.
        </p>
      </div>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Evals />
      </Suspense>
    </>
  );
}
