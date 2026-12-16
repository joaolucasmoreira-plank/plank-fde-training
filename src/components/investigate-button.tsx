"use client";

import { Search } from "lucide-react";
import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";
import type { InvestigateState } from "@/lib/requests/actions";

/**
 * Submits its form, and while the action runs is disabled and shows a
 * spinner and "Investigating…".
 */
export function InvestigateButton() {
  return (
    <PendingButton variant="outline" busy="Investigating…">
      <Search aria-hidden />
      Investigate
    </PendingButton>
  );
}

const idle: InvestigateState = {};

/**
 * The Investigate button in a form that runs `action`, the request's
 * investigation, with why the last one failed under it.
 */
export function InvestigateForm({
  action,
}: {
  action: (previous: InvestigateState) => Promise<InvestigateState>;
}) {
  const [state, formAction] = useActionState(action, idle);
  return (
    <form action={formAction} className="flex flex-col items-start gap-2">
      <InvestigateButton />
      <p aria-live="polite" className="text-sm text-destructive empty:hidden">
        {state.error}
      </p>
    </form>
  );
}
