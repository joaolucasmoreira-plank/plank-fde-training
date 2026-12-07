"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { submitRequest, type SubmitRequestState } from "@/lib/requests/actions";
import { priorities, teams } from "@/lib/requests/options";

const emptyState: SubmitRequestState = {};

/** The submitted value if it is one of the options, otherwise the default. */
function pick<T extends string>(
  options: readonly T[],
  value: string | undefined,
  fallback: T,
) {
  return options.find((option) => option === value) ?? fallback;
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} className="text-sm text-destructive">
      {message}
    </p>
  );
}

export function RequestForm({
  initialState = emptyState,
}: {
  /** Errors and values to start with. Only tests pass one. */
  initialState?: SubmitRequestState;
}) {
  const [state, formAction, pending] = useActionState(
    submitRequest,
    initialState,
  );
  const { errors = {}, values = {} } = state;
  const team = pick(teams, values.team, "operations");
  const priority = pick(priorities, values.priority, "normal");

  const field = (name: keyof NonNullable<SubmitRequestState["errors"]>) => ({
    id: name,
    name,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${name}-error` : undefined,
  });

  return (
    <form action={formAction} className="flex flex-col gap-5" noValidate>
      <div className="flex flex-col gap-2">
        <Label htmlFor="title">Title</Label>
        <Input
          {...field("title")}
          defaultValue={values.title}
          maxLength={120}
          required
        />
        <FieldError id="title-error" message={errors.title} />
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="details">Details</Label>
        <Textarea
          {...field("details")}
          defaultValue={values.details}
          maxLength={2000}
          required
        />
        <FieldError id="details-error" message={errors.details} />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="team">Team</Label>
          <NativeSelect
            {...field("team")}
            // React resets the form after the action, and a mounted select
            // keeps the default it first rendered with. Keying on the value
            // remounts it, so the reset keeps what was submitted.
            key={team}
            className="w-full"
            defaultValue={team}
          >
            {teams.map((team) => (
              <NativeSelectOption key={team} value={team}>
                {team}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldError id="team-error" message={errors.team} />
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="priority">Priority</Label>
          <NativeSelect
            {...field("priority")}
            // Keyed for the same reason as the team select.
            key={priority}
            className="w-full"
            defaultValue={priority}
          >
            {priorities.map((priority) => (
              <NativeSelectOption key={priority} value={priority}>
                {priority}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldError id="priority-error" message={errors.priority} />
        </div>
      </div>

      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Submitting…" : "Submit request"}
        </Button>
      </div>
    </form>
  );
}
