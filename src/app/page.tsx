import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { config } from "@/lib/config";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="mx-auto flex w-full max-w-3xl items-center justify-between px-6 py-6">
        <h1 className="text-lg font-semibold tracking-tight">{config.name}</h1>
        <nav>
          <Link
            href="/settings"
            className={buttonVariants({ variant: "ghost" })}
          >
            Settings
          </Link>
        </nav>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-8 px-6 py-16">
        <p className="text-2xl leading-relaxed text-pretty sm:text-3xl">
          {config.name} is an enterprise workflow platform. It takes the
          repetitive work that moves between people and systems, such as
          requests, approvals and handoffs, and runs it from start to finish, so
          your team can spend its time on the work that needs them.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            href="/settings"
            className={buttonVariants({ size: "lg", className: "px-4" })}
          >
            Settings
          </Link>
          {/* An API route, not a page: a plain <a> so Next.js doesn't prefetch it. */}
          <a
            href="/api/health"
            className={buttonVariants({
              size: "lg",
              variant: "outline",
              className: "px-4",
            })}
          >
            Health check
          </a>
        </div>
      </main>
    </div>
  );
}
