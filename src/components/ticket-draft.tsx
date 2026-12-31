"use client";

import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";
import { type Decision, decideDraft } from "@/lib/ticket-draft-actions";

/**
 * A ticket or comment the assistant prepared, whole and as plain text, so
 * nothing hides in formatting. Nothing is sent until the person presses Send.
 */
export function TicketDraft({ id, preview }: { id: string; preview: string }) {
  const [{ error, done, link }, action] = useActionState<Decision, FormData>(
    decideDraft.bind(null, id),
    {},
  );
  return (
    <section
      aria-label="Draft for GitHub"
      className="rounded-lg border bg-card text-sm"
    >
      <pre className="px-3.5 py-3 font-sans leading-6 break-words whitespace-pre-wrap">
        {preview}
      </pre>
      <div className="flex flex-col gap-3 border-t px-3.5 py-2.5">
        {error && (
          <p role="alert" className="break-words text-destructive">
            {error}
          </p>
        )}
        {done ? (
          <p role="status">
            {done}{" "}
            {link && (
              <a
                href={link}
                target="_blank"
                rel="noreferrer"
                className="font-medium underline underline-offset-4"
              >
                Open on GitHub
              </a>
            )}
          </p>
        ) : (
          <form action={action} className="flex gap-2">
            <PendingButton
              name="decision"
              value="send"
              size="sm"
              busy="Sending…"
            >
              Send to GitHub
            </PendingButton>
            <PendingButton
              name="decision"
              value="cancel"
              size="sm"
              variant="outline"
              busy="Cancelling…"
            >
              Cancel
            </PendingButton>
          </form>
        )}
      </div>
    </section>
  );
}
