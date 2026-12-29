"use client";

import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";

/** Runs a sync action, and says so when it fails. */
export function SyncButton({
  action,
  busy,
  children,
}: {
  action: () => Promise<{ error?: string }>;
  /** What the button says while it runs. */
  busy: string;
  children: React.ReactNode;
}) {
  const [state, submit] = useActionState(action, {});

  return (
    <form action={submit} className="contents">
      <PendingButton variant="outline" busy={busy}>
        {children}
      </PendingButton>
      <p
        aria-live="polite"
        className="order-last w-full text-sm text-destructive empty:hidden"
      >
        {state.error}
      </p>
    </form>
  );
}
