"use client";

import { RefreshCw } from "lucide-react";
import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";
import { syncNow } from "@/lib/ticket-actions";

/** Pulls the tickets now, and says so when it fails. */
export function SyncButton() {
  const [state, action] = useActionState(syncNow, {});

  return (
    <form action={action} className="contents">
      <PendingButton variant="outline" busy="Syncing…">
        <RefreshCw aria-hidden />
        Sync now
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
