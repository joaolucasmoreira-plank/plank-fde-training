import Link from "next/link";

import { config } from "@/lib/config";

export function SiteFooter() {
  return (
    <footer className="mt-auto border-t">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-6 py-6 text-sm text-muted-foreground">
        <p>
          {config.name} · {config.environment} ·{" "}
          <span className="font-mono">{config.commit}</span>
        </p>
        <nav className="flex gap-4">
          <Link href="/admin/settings" className="hover:text-foreground">
            Settings
          </Link>
          {/* An API route, not a page: a plain <a> so Next.js doesn't prefetch it. */}
          <a href="/api/health" className="hover:text-foreground">
            Health check
          </a>
        </nav>
      </div>
    </footer>
  );
}
