"use client";

import { cn } from "cn";
import { Loader2 } from "lucide-react";
import { useActionState, useRef, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";
import { maxUploadBytes, type UploadState } from "@/lib/upload";

type Labels = {
  /** The button's text. */
  label: string;
  /** The button's text while the action runs, such as "Reading the recording…". */
  pending: string;
  /** The icon before the label, drawn by the page, such as `<Video />`. */
  icon: ReactNode;
};

/** Opens the file picker, and while the form's action runs says what it's doing. */
function PickButton({
  label,
  pending: pendingLabel,
  icon,
  onPick,
}: Labels & { onPick: () => void }) {
  const { pending } = useFormStatus();
  return (
    <Button type="button" variant="outline" disabled={pending} onClick={onPick}>
      {pending ? (
        <>
          <Loader2 aria-hidden className="animate-spin" />
          {pendingLabel}
        </>
      ) : (
        <>
          {icon}
          {label}
        </>
      )}
    </Button>
  );
}

const idle: UploadState = {};

/**
 * A button that opens the file picker, and choosing a file submits it to
 * `action` under `name`. A file over 4 MB is refused here, before it is
 * sent, since the server can't take it.
 */
export function FileUpload({
  action,
  name,
  accept,
  align = "end",
  ...labels
}: Labels & {
  action: (previous: UploadState, formData: FormData) => Promise<UploadState>;
  /** The form field the file is sent as. */
  name: string;
  /** The file types the picker offers, as the input's `accept`. */
  accept: string;
  /** Which side the button and its message sit on. */
  align?: "start" | "end";
}) {
  const [state, formAction] = useActionState(action, idle);
  const [tooBig, setTooBig] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);

  function picked(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const over = file.size > maxUploadBytes;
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
      className={cn(
        "flex flex-col gap-2",
        align === "end" ? "items-end" : "items-start",
      )}
    >
      <input
        ref={input}
        type="file"
        name={name}
        accept={accept}
        hidden
        onChange={picked}
      />
      <PickButton {...labels} onPick={() => input.current?.click()} />
      <p aria-live="polite" className="text-sm text-destructive empty:hidden">
        {tooBig ? "That file is over 4 MB. Choose a smaller one." : state.error}
      </p>
    </form>
  );
}
