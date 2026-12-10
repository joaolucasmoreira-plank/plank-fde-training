import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { config } from "@/lib/config";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col">
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-8 px-6 py-16">
        <h1 className="sr-only">{config.name}</h1>
        <p className="text-2xl leading-relaxed text-pretty sm:text-3xl">
          {config.name} is an enterprise workflow platform. It takes the
          repetitive work that moves between people and systems, such as
          requests, approvals and handoffs, and runs it from start to finish, so
          your team can spend its time on the work that needs them.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            href="/chat"
            className={buttonVariants({ size: "lg", className: "px-4" })}
          >
            Chat
          </Link>
          <Link
            href="/admin/settings"
            className={buttonVariants({
              size: "lg",
              variant: "outline",
              className: "px-4",
            })}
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
