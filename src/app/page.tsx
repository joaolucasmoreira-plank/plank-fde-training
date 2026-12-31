import Link from "next/link";
import { Suspense } from "react";

import { ForLevel } from "@/components/for-level";
import { HealthCheck } from "@/components/health-check";
import { buttonVariants } from "@/components/ui/button";
import { customer } from "@/lib/customer";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col">
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-8 px-6 py-16">
        <h1 className="sr-only">{customer.assistant}</h1>
        <p className="text-2xl leading-relaxed text-pretty sm:text-3xl">
          {customer.assistant} is an enterprise workflow platform. It takes the
          repetitive work that moves between people and systems, such as
          requests, approvals and handoffs, and runs it from start to finish, so
          your team can spend its time on the work that needs them.
        </p>
        <div className="flex flex-wrap gap-3">
          <Suspense
            // Holds the button's place, so the others don't move.
            fallback={
              <span
                aria-hidden
                className={buttonVariants({
                  size: "lg",
                  className: "invisible px-4",
                })}
              >
                Chat
              </span>
            }
          >
            <ForLevel level="agent" signedOut>
              <Link
                href="/chat"
                className={buttonVariants({ size: "lg", className: "px-4" })}
              >
                Chat
              </Link>
            </ForLevel>
          </Suspense>
          <Link
            href="/settings"
            className={buttonVariants({
              size: "lg",
              variant: "outline",
              className: "px-4",
            })}
          >
            Settings
          </Link>
          <HealthCheck />
        </div>
      </main>
    </div>
  );
}
