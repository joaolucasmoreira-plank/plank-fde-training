"use client";

import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";
import { Input } from "@/components/ui/input";
import type { AskRecordingState } from "@/lib/requests/actions";

const idle: AskRecordingState = {};

/**
 * A question about one recording, sent to `action`, with the last question
 * asked and its answer, or why it got none, under it.
 */
export function RecordingQuestion({
  action,
}: {
  action: (
    previous: AskRecordingState,
    formData: FormData,
  ) => Promise<AskRecordingState>;
}) {
  const [state, formAction] = useActionState(action, idle);
  return (
    <div className="flex flex-col gap-2">
      <form action={formAction} className="flex gap-2">
        <Input
          name="question"
          aria-label="Ask about this recording"
          placeholder="Ask about this recording"
          maxLength={500}
          required
        />
        <PendingButton variant="outline" busy="Asking…">
          Ask
        </PendingButton>
      </form>
      <div
        aria-live="polite"
        className="flex flex-col gap-1 text-sm empty:hidden"
      >
        {state.question && (
          <p className="text-muted-foreground">{state.question}</p>
        )}
        {state.answer && <p>{state.answer}</p>}
        {state.error && <p className="text-destructive">{state.error}</p>}
      </div>
    </div>
  );
}
