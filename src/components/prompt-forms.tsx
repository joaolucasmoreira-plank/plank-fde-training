"use client";

import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { addPromptVersion, saveSplit } from "@/lib/prompt-actions";
import type { PromptVersion } from "@/lib/prompts";

const day = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeZone: "UTC",
});

function FormError({ id, message }: { id: string; message?: string }) {
  return (
    <p
      id={id}
      aria-live="polite"
      className="text-sm text-destructive empty:hidden"
    >
      {message}
    </p>
  );
}

/** Each version with its share of traffic, and a button that saves them all. */
export function SplitForm({ versions }: { versions: PromptVersion[] }) {
  const [{ error, values }, action] = useActionState(saveSplit, {});

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      {versions.map(({ version, note, text, share, createdAt }) => {
        const field = `share-${version}`;
        return (
          <Card key={version} className="gap-3 px-(--card-spacing)">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <h2 className="font-medium">Version {version}</h2>
                <p className="text-sm break-words text-muted-foreground">
                  {note} ·{" "}
                  <time dateTime={createdAt}>
                    {day.format(new Date(createdAt))}
                  </time>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Label htmlFor={field}>
                  Share<span className="sr-only"> of version {version}</span>
                </Label>
                <Input
                  id={field}
                  name={field}
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  defaultValue={values?.[field] ?? share}
                  aria-invalid={error ? true : undefined}
                  aria-describedby="split-error"
                  className="w-20 tabular-nums"
                />
                <span aria-hidden className="text-sm text-muted-foreground">
                  %
                </span>
              </div>
            </div>
            <pre className="max-h-64 overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs break-words whitespace-pre-wrap">
              {text}
            </pre>
          </Card>
        );
      })}
      <FormError id="split-error" message={error} />
      <div>
        <PendingButton busy="Saving…">Save the split</PendingButton>
      </div>
    </form>
  );
}

/** Adds a version, starting from the newest one's text. */
export function NewVersionForm({ newest }: { newest: string }) {
  const [{ error, values }, action] = useActionState(addPromptVersion, {});

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-2">
        <Label htmlFor="note">Note</Label>
        <Input
          id="note"
          name="note"
          defaultValue={values?.note}
          placeholder="What changed, in a few words"
          aria-describedby="version-error"
          required
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="text">Prompt</Label>
        <Textarea
          id="text"
          name="text"
          defaultValue={values?.text ?? newest}
          aria-describedby="version-error"
          className="max-h-96 font-mono text-xs md:text-xs"
          required
        />
      </div>
      <FormError id="version-error" message={error} />
      <div>
        <PendingButton busy="Adding…">Add the version</PendingButton>
      </div>
    </form>
  );
}
