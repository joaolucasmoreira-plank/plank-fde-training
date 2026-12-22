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

/** The reason the file was refused, hidden while the next file is being read. */
function Message({ children }: { children?: string }) {
  const { pending } = useFormStatus();
  return (
    <p aria-live="polite" className="text-sm text-destructive empty:hidden">
      {pending ? undefined : children}
    </p>
  );
}

const idle: UploadState = {};

/**
 * A button that opens the file picker, and choosing a file submits it to
 * `action` under `name`. A file over 4 MB is refused here, before it is
 * sent, since the server can't take it. With `multiple`, it takes up to that
 * many files at once, 4 MB in all.
 */
export function FileUpload({
  action,
  name,
  accept,
  align = "end",
  multiple,
  ...labels
}: Labels & {
  action: (previous: UploadState, formData: FormData) => Promise<UploadState>;
  /** The form field the file is sent as. */
  name: string;
  /** The file types the picker offers, as the input's `accept`. */
  accept: string;
  /** Which side the button and its message sit on. */
  align?: "start" | "end";
  /** The most files one upload takes; without it, the picker takes one. */
  multiple?: number;
}) {
  const [state, formAction] = useActionState(action, idle);
  const [refusal, setRefusal] = useState<string>();
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);

  function picked(event: React.ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    if (files.length === 0) return;
    const size = files.reduce((total, file) => total + file.size, 0);
    const reason =
      multiple && files.length > multiple
        ? `Choose at most ${multiple} files at a time.`
        : size <= maxUploadBytes
          ? undefined
          : multiple
            ? "These files come to over 4 MB. Choose fewer."
            : "That file is over 4 MB. Choose a smaller one.";
    setRefusal(reason);
    if (reason) {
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
        multiple={multiple !== undefined}
        hidden
        onChange={picked}
      />
      <PickButton {...labels} onPick={() => input.current?.click()} />
      <Message>{refusal ?? state.error}</Message>
    </form>
  );
}
