import type { Metadata } from "next";
import { Suspense } from "react";

import { Evals } from "@/components/evals";

export const metadata: Metadata = {
  title: "Evals",
  description: "The recorded evals, on Fieldstone Supply's test cases.",
};

export default function AdminEvalsPage() {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Evals</h1>
        <p className="text-muted-foreground">
          Every recorded run of the 3 evals, which use Fieldstone Supply&apos;s
          test cases. Then the fallbacks of the last day, the framework
          comparison and what the fleet did.
        </p>
      </div>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Evals />
      </Suspense>
    </>
  );
}
