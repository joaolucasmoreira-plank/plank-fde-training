import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { config } from "@/lib/config";

export function SiteHeader() {
  return (
    <header className="border-b">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between px-6 py-4">
        <Link href="/" className="text-lg font-semibold tracking-tight">
          {config.name}
        </Link>
        <nav className="flex items-center gap-1">
          <Link
            href="/requests"
            className={buttonVariants({ variant: "ghost" })}
          >
            Requests
          </Link>
          <Link
            href="/policies"
            className={buttonVariants({ variant: "ghost" })}
          >
            Policies
          </Link>
          <Link href="/admin" className={buttonVariants({ variant: "ghost" })}>
            Admin
          </Link>
        </nav>
      </div>
    </header>
  );
}
