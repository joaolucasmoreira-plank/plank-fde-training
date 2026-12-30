"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  PriorityLabel,
  TeamLabel,
  priorityDisplay,
} from "@/components/request-tags";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { submitRequest, type SubmitRequestState } from "@/lib/requests/actions";
import { priorities } from "@/lib/requests/options";

const emptyState: SubmitRequestState = {};

/** What the select shows for its chosen value. */
const priorityItems = Object.fromEntries(
  priorities.map((priority) => [
    priority,
    <PriorityLabel key={priority} priority={priority} />,
  ]),
);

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
    <p id={id} role="alert" className="text-sm text-destructive">
      {message}
    </p>
  );
}

type FormAction = (
  previous: SubmitRequestState,
  formData: FormData,
) => Promise<SubmitRequestState>;

export function RequestForm({
  teams,
  defaultTeam,
  action = submitRequest,
  initialState = emptyState,
  submitLabel = "Submit request",
  pendingLabel = "Submitting…",
}: {
  /** The customer's teams, each id with its name. */
  teams: Record<string, string>;
  defaultTeam: string;
  /** What the form submits to: a new request by default. */
  action?: FormAction;
  /** Errors and values to start with, such as a request's current values. */
  initialState?: SubmitRequestState;
  submitLabel?: string;
  pendingLabel?: string;
}) {
  const [state, formAction, pending] = useActionState(action, initialState);
  const { errors = {}, values = {}, formError } = state;
  const team = pick(Object.keys(teams), values.team, defaultTeam);
  const priority = pick(priorities, values.priority, "normal");

  const teamItems = Object.fromEntries(
    Object.entries(teams).map(([id, label]) => [
      id,
      <TeamLabel key={id} team={id} label={label} />,
    ]),
  );

  type Field = keyof NonNullable<SubmitRequestState["errors"]>;

  /** Id and error wiring for the element the label points at. */
  const trigger = (name: Field) => ({
    id: name,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${name}-error` : undefined,
  });

  const field = (name: Field) => ({ ...trigger(name), name });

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
          <Select
            // Keyed so a new submitted value remounts the select with it as
            // the default, whatever happens when React resets the form.
            key={team}
            name="team"
            defaultValue={team}
            items={teamItems}
          >
            <SelectTrigger {...trigger("team")} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(teams).map(([id, label]) => (
                <SelectItem key={id} value={id} label={label}>
                  {teamItems[id]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id="team-error" message={errors.team} />
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="priority">Priority</Label>
          <Select
            key={priority}
            name="priority"
            defaultValue={priority}
            items={priorityItems}
          >
            <SelectTrigger {...trigger("priority")} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {priorities.map((option) => (
                <SelectItem
                  key={option}
                  value={option}
                  label={priorityDisplay[option].label}
                >
                  <PriorityLabel priority={option} />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id="priority-error" message={errors.priority} />
        </div>
      </div>

      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}

      <div>
        <Button type="submit" disabled={pending}>
          {pending ? pendingLabel : submitLabel}
        </Button>
      </div>
    </form>
  );
}
