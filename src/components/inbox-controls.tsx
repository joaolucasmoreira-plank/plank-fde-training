"use client";

import { Bell, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { reviewDocument, runReminders } from "@/lib/inbox-actions";
import type { UploadState } from "@/lib/upload";

/** How often a page waiting on a run asks the server again, in milliseconds. */
export const refreshEvery = 2000;

/**
 * Refreshes the page every 2 seconds while `active` is truthy, for at most
 * `forMs` when given, so rows a workflow is moving update without a reload.
 * A new `active` value, such as the time of another send, starts again.
 * Answers whether it is still refreshing.
 */
function useRefreshing(
  active: boolean | number | string | undefined,
  forMs?: number,
) {
  const router = useRouter();
  const [stoppedFor, setStoppedFor] = useState<typeof active>();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), refreshEvery);
    const stop =
      forMs === undefined
        ? undefined
        : setTimeout(() => {
            clearInterval(timer);
            setStoppedFor(active);
          }, forMs);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [active, forMs, router]);
  return Boolean(active) && stoppedFor !== active;
}

/**
 * Refreshes the page while a document is still being read, for up to 5
 * minutes, so a run that never finishes doesn't keep the page polling.
 * `running` is the running items' ids and statuses, empty when none runs: a
 * new one, or an item moving to another status, starts the 5 minutes again.
 */
export function InboxRefresh({ running }: { running: string }) {
  useRefreshing(running, 5 * 60_000);
  return null;
}

/** What a button's action answered, and when it last sent its event. */
type Sent = UploadState & { sentAt?: number };

/**
 * Approve and Reject for a document waiting for a review. Once a decision is
 * sent, the page refreshes until the run moves the row on, which unmounts
 * these buttons. If the row is still waiting after a minute, as when the
 * decision reached the engine before the run began to wait for it, the
 * buttons come back, to send it again.
 */
export function ReviewButtons({
  id,
  assistant,
}: {
  id: string;
  /** What the assistant is called. */
  assistant: string;
}) {
  const [state, action, pending] = useActionState<Sent, FormData>(
    async (previous, formData) => {
      const answer = await reviewDocument(previous, formData);
      return answer.error ? answer : { sentAt: Date.now() };
    },
    {},
  );
  const refreshing = useRefreshing(state.sentAt, 60_000);
  const busy = pending || refreshing;
  const stalled = state.sentAt !== undefined && !busy;

  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="id" value={id} />
      <div className="flex gap-2">
        <Button
          type="submit"
          name="decision"
          value="approve"
          size="sm"
          disabled={busy}
        >
          Approve
        </Button>
        <Button
          type="submit"
          name="decision"
          value="reject"
          size="sm"
          variant="outline"
          disabled={busy}
        >
          Reject
        </Button>
      </div>
      <p aria-live="polite" className="text-sm text-destructive empty:hidden">
        {state.error ??
          (stalled
            ? `${assistant} hasn't taken this decision yet. Send it again.`
            : null)}
      </p>
    </form>
  );
}

/**
 * Runs the morning reminders now, then refreshes the page for 10 seconds,
 * so the outbox shows what they wrote.
 */
export function RemindersButton() {
  const [state, action, pending] = useActionState<Sent, FormData>(async () => {
    const answer = await runReminders();
    return answer.error ? answer : { sentAt: Date.now() };
  }, {});
  useRefreshing(state.sentAt, 10_000);

  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? (
          <Loader2 aria-hidden className="animate-spin" />
        ) : (
          <Bell aria-hidden />
        )}
        Run the reminders now
      </Button>
      <p aria-live="polite" className="text-sm text-destructive empty:hidden">
        {state.error}
      </p>
    </form>
  );
}
