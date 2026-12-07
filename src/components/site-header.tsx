import { cn } from "cn";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { config } from "@/lib/config";

// Tighter on phones, so the logo and all three links fit a 320px screen.
const navLink = cn(buttonVariants({ variant: "ghost" }), "px-2 sm:px-2.5");

export function SiteHeader() {
  return (
    <header className="border-b">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <Link href="/" className="text-lg font-semibold tracking-tight">
          {config.name}
        </Link>
        <nav className="flex items-center gap-1">
          <Link href="/requests" className={navLink}>
            Requests
          </Link>
          <Link href="/policies" className={navLink}>
            Policies
          </Link>
          <Link href="/admin" className={navLink}>
            Admin
          </Link>
        </nav>
      </div>
    </header>
  );
}
