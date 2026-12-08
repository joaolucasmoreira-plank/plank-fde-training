"use client";

import NextError from "next/error";
import posthog from "posthog-js";
import { useEffect } from "react";

// Catches errors in the root layout, which the route-level error.tsx cannot.
export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  useEffect(() => {
    posthog.captureException(error);
  }, [error]);

  return (
    // global-error replaces the root layout, so it must render html and body.
    <html lang="en">
      <body>
        <NextError statusCode={0} />
      </body>
    </html>
  );
}
