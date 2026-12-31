"use client";

import { UserPlus } from "lucide-react";
import { useActionState, useState } from "react";

import { PendingButton } from "@/components/pending-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { levels } from "@/lib/levels";
import { submitPerson } from "@/lib/people-actions";

export function LevelSelect({
  level,
  onChoose,
  ...trigger
}: {
  level: string;
  onChoose?: (level: string) => void;
} & React.ComponentProps<typeof SelectTrigger>) {
  return (
    // Keyed so a saved or submitted level becomes the default.
    <Select
      key={level}
      name="level"
      defaultValue={level}
      onValueChange={(chosen) => chosen && onChoose?.(chosen)}
    >
      <SelectTrigger className="w-28" {...trigger}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {levels.map((one) => (
          <SelectItem key={one} value={one}>
            {one}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function FormError({ message }: { message?: string }) {
  return (
    <p
      aria-live="polite"
      className="text-sm whitespace-normal text-destructive empty:hidden"
    >
      {message}
    </p>
  );
}

/** Adds someone to the list, as a viewer unless another level is chosen. */
export function AddPersonForm() {
  const [{ error, values, added }, action] = useActionState(submitPerson, {});
  return (
    <form action={action} className="flex flex-col gap-3" noValidate>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
        <div className="flex flex-1 flex-col gap-2">
          <Label htmlFor="name">Name</Label>
          <Input
            id="name"
            name="name"
            defaultValue={values?.name}
            autoComplete="off"
            required
          />
        </div>
        <div className="flex flex-1 flex-col gap-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            defaultValue={values?.email}
            autoComplete="off"
            required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="level">Level</Label>
          <LevelSelect
            key={added} // Back to viewer, so the next person isn't an admin too.
            id="level"
            level={values?.level || "viewer"}
          />
        </div>
        <PendingButton busy="Adding…">
          <UserPlus aria-hidden />
          Add
        </PendingButton>
      </div>
      <FormError message={error} />
    </form>
  );
}

/** Shows while a row in the same `group/people` has a level that isn't saved. */
export function UnsavedNotice() {
  return (
    <p
      role="status"
      className="hidden rounded-md border border-dashed px-3 py-2 text-sm group-has-data-unsaved/people:block"
    >
      There are unsaved changes. Press Save on each changed row.
    </p>
  );
}

/**
 * The level of a person or a service, with a button that removes them and, once another level is
 * chosen, one that saves it. Until it's saved, the form is marked as unsaved,
 * which shows `UnsavedNotice`. Key it by the saved level, so it starts over
 * once that changes. The action gets who it's about in `field`.
 */
export function LevelForm({
  action: change,
  field,
  who,
  level,
}: {
  action: (
    previous: { error?: string },
    formData: FormData,
  ) => Promise<{ error?: string }>;
  field: "email" | "service";
  who: string;
  level: string;
}) {
  const [{ error }, action, saving] = useActionState(change, {});
  const [chosen, setChosen] = useState(level);
  const unsaved = chosen !== level;
  return (
    <form
      action={action}
      data-unsaved={unsaved || undefined}
      className="flex flex-col gap-1"
    >
      <input type="hidden" name={field} value={who} />
      <div className="flex items-center gap-2">
        <LevelSelect
          level={level}
          onChoose={setChosen}
          disabled={saving}
          aria-label={`Level of ${who}`}
        />
        <PendingButton
          name="change"
          value="level"
          // Its place is kept, so Remove never moves under a second click.
          className={unsaved ? undefined : "invisible"}
          busy="Saving…"
          aria-label={`Save the level of ${who}`}
        >
          Save
        </PendingButton>
        <PendingButton
          name="change"
          value="remove"
          variant="ghost"
          busy="Removing…"
          aria-label={`Remove ${who}`}
        >
          Remove
        </PendingButton>
      </div>
      <FormError message={error} />
    </form>
  );
}
