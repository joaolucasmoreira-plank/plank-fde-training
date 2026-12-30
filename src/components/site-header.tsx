import Link from "next/link";
import { Suspense } from "react";

import { AccountNav } from "@/components/account-nav";
import { customer } from "@/lib/customer";

export function SiteHeader() {
  return (
    <header className="border-b">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <Link href="/" className="text-lg font-semibold tracking-tight">
          {customer.assistant}
        </Link>
        <nav className="flex items-center gap-1">
          {/* Every link depends on who's signed in: reads the session, so it
              streams in after the logo. */}
          <Suspense fallback={null}>
            <AccountNav />
          </Suspense>
        </nav>
      </div>
    </header>
  );
}
