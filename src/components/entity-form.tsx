"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Field } from "@/lib/entity";
import { type EntityFormState, submitRecord } from "@/lib/entity-actions";

/** A field, with the most characters it takes. */
export type FormField = Field & { maxLength: number };

const notSet = "Not set";

function Choice({
  field: { options, default: fallback, required },
  value,
  trigger,
}: {
  field: Extract<Field, { type: "choice" }>;
  value: string | undefined;
  trigger: { id: string };
}) {
  const chosen = value ?? fallback ?? "";
  // An empty value isn't sent, so it stands for no choice.
  const items =
    fallback === undefined && !required ? ["", ...options] : options;
  return (
    // Keyed so a submitted value remounts the select with it as the default.
    <Select
      key={chosen}
      name={trigger.id}
      defaultValue={chosen}
      items={{
        "": required ? "Choose…" : notSet,
        ...Object.fromEntries(options.map((option) => [option, option])),
      }}
    >
      <SelectTrigger {...trigger} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((option) => (
          <SelectItem key={option} value={option}>
            {option || notSet}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The form that adds a record of an entity: short fields side by side, those with several lines across. */
export function EntityForm({
  plural,
  submitLabel,
  fields,
  initialState = {},
}: {
  /** The entity's plural name, which the action knows it by. */
  plural: string;
  submitLabel: string;
  fields: readonly FormField[];
  /** Errors and values to start with. */
  initialState?: EntityFormState;
}) {
  const [state, action, pending] = useActionState(
    submitRecord.bind(null, plural),
    initialState,
  );
  const { errors = {}, values = {}, formError, added } = state;

  return (
    <form action={action} className="flex flex-col gap-5" noValidate>
      {/* Keyed so the fields start again once a record is added. */}
      <div key={added} className="grid gap-5 sm:grid-cols-2">
        {fields.map((field) => {
          const { name, label, type, required, maxLength } = field;
          const error = errors[name];
          // Prefixed, as `submitRecord` reads it, so no field takes the id of
          // something else on the page or hides one of the form's own methods,
          // such as reset().
          const id = `field-${name}`;
          const wiring = {
            id,
            "aria-invalid": error ? true : undefined,
            "aria-describedby": error ? `${id}-error` : undefined,
          };
          const input = {
            ...wiring,
            name: id,
            defaultValue: values[name],
            maxLength,
            required,
          };
          const wide = type === "text" && field.multiline;
          return (
            <div
              key={name}
              className={`flex flex-col gap-2 ${wide ? "sm:col-span-2" : ""}`}
            >
              <Label htmlFor={id}>{label}</Label>
              {type === "choice" ? (
                <Choice field={field} value={values[name]} trigger={wiring} />
              ) : wide ? (
                <Textarea {...input} />
              ) : (
                <Input
                  {...input}
                  type={{ text: "text", email: "email", phone: "tel" }[type]}
                />
              )}
              {error && (
                <p
                  id={`${id}-error`}
                  role="alert"
                  className="text-sm text-destructive"
                >
                  {error}
                </p>
              )}
            </div>
          );
        })}
      </div>
      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
