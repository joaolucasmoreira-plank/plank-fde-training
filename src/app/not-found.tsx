import type { Metadata } from "next";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { config } from "@/lib/config";

export const metadata: Metadata = {
  title: `Page not found · ${config.name}`,
};

export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-6 px-6 py-16">
      <p className="font-mono text-sm text-muted-foreground">404</p>
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="text-lg text-muted-foreground">
        This page doesn&apos;t exist or has moved.
      </p>
      <div>
        <Link
          href="/"
          className={buttonVariants({ size: "lg", className: "px-4" })}
        >
          Back to {config.name}
        </Link>
      </div>
    </main>
  );
}
