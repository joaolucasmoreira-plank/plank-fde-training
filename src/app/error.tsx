"use client";

import Link from "next/link";
import posthog from "posthog-js";
import { useEffect } from "react";

import { Button, buttonVariants } from "@/components/ui/button";

/** The digest Next.js gives a Server Component error, which the server logs. */
function digestOf(error: unknown): string | undefined {
  if (error instanceof Error && "digest" in error) {
    return typeof error.digest === "string" ? error.digest : undefined;
  }
}

// Next.js shows this in place of any page that throws while rendering. In
// production, a Server Component's error arrives without its message, so the
// page shows only the digest, which matches the error in the server log.
export default function ErrorPage({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    // An error boundary catches the error before PostHog's autocapture sees it.
    posthog.captureException(error);
    console.error(error);
  }, [error]);

  const digest = digestOf(error);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-6 px-6 py-16">
      <p className="font-mono text-sm text-muted-foreground">Error</p>
      <h1 className="text-3xl font-semibold tracking-tight">
        Something went wrong
      </h1>
      <p className="text-lg text-muted-foreground">
        This page couldn&apos;t load. Try again, or come back in a moment.
      </p>
      {digest && (
        <p className="font-mono text-xs text-muted-foreground">
          Reference: {digest}
        </p>
      )}
      <div className="flex gap-3">
        <Button size="lg" className="px-4" onClick={retry}>
          Try again
        </Button>
        <Link
          href="/"
          className={buttonVariants({
            variant: "outline",
            size: "lg",
            className: "px-4",
          })}
        >
          Back to home
        </Link>
      </div>
    </main>
  );
}
