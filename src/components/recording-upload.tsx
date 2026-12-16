"use client";

import { Loader2, Video } from "lucide-react";
import { useActionState, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";
import { maxRecordingBytes } from "@/lib/recording-size";
import type { AttachRecordingState } from "@/lib/requests/actions";

/** Opens the file picker, and while the form's action runs shows that WorkBot is reading. */
function AttachButton({ onPick }: { onPick: () => void }) {
  const { pending } = useFormStatus();
  return (
    <Button type="button" variant="outline" disabled={pending} onClick={onPick}>
      {pending ? (
        <>
          <Loader2 aria-hidden className="animate-spin" />
          Reading the recording…
        </>
      ) : (
        <>
          <Video aria-hidden />
          Attach a recording
        </>
      )}
    </Button>
  );
}

const idle: AttachRecordingState = {};

/**
 * Attach a recording: a button that opens the file picker, and choosing a
 * video submits it to `action`. A file over 4 MB is refused here, before it
 * is sent, since the server can't take it.
 */
export function RecordingUpload({
  action,
}: {
  action: (
    previous: AttachRecordingState,
    formData: FormData,
  ) => Promise<AttachRecordingState>;
}) {
  const [state, formAction] = useActionState(action, idle);
  const [tooBig, setTooBig] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);

  function picked(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const over = file.size > maxRecordingBytes;
    setTooBig(over);
    if (over) {
      event.target.value = "";
      return;
    }
    form.current?.requestSubmit();
  }

  return (
    <form
      ref={form}
      action={formAction}
      className="flex flex-col items-end gap-2"
    >
      <input
        ref={input}
        type="file"
        name="recording"
        accept="video/*"
        hidden
        onChange={picked}
      />
      <AttachButton onPick={() => input.current?.click()} />
      <p aria-live="polite" className="text-sm text-destructive empty:hidden">
        {tooBig
          ? "That recording is over 4 MB. Attach a shorter one."
          : state.error}
      </p>
    </form>
  );
}
