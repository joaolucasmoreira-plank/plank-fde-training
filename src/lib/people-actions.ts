"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { requireUser } from "@/lib/auth";
import {
  AccessLevel,
  addPerson,
  changeLevel,
  Email,
  NewPerson,
  PeopleError,
  removePerson,
} from "@/lib/people";

// The users page's actions (/admin/users). Each checks for an admin before it
// reads or changes anything.

const page = "/admin/users";

/** What a form shows after its action: why it was refused, and what was typed. */
export type PeopleFormState = {
  error?: string;
  values?: { name: string; email: string; level: string };
  /** How many people this form has added, so it starts over after each. */
  added?: number;
};

/** Runs a change, then shows it, or gives back why the list refuses it. */
async function apply(change: () => Promise<void>): Promise<PeopleFormState> {
  try {
    await change();
  } catch (error) {
    if (!(error instanceof PeopleError)) throw error;
    return { error: error.message };
  }
  refresh();
  return {};
}

const messages = (error: z.ZodError) =>
  error.issues.map(({ message }) => message).join(" ");

export async function submitPerson(
  { added = 0 }: PeopleFormState,
  formData: FormData,
): Promise<PeopleFormState> {
  await requireUser(page, "admin");
  const values = {
    name: String(formData.get("name") ?? ""),
    email: String(formData.get("email") ?? ""),
    level: String(formData.get("level") ?? ""),
  };
  const parsed = NewPerson.safeParse(values);
  if (!parsed.success) {
    return { error: messages(parsed.error), values, added };
  }
  const { error } = await apply(() => addPerson(parsed.data));
  return error ? { error, values, added } : { added: added + 1 };
}

const Change = z.discriminatedUnion("change", [
  z.object({ change: z.literal("level"), email: Email, level: AccessLevel }),
  z.object({ change: z.literal("remove"), email: Email }),
]);

/** Changes someone's level, or removes them. */
export async function changePerson(
  _previous: PeopleFormState,
  formData: FormData,
): Promise<PeopleFormState> {
  await requireUser(page, "admin");
  // A row sends only what this accepts, so anything else throws.
  const input = Change.parse(Object.fromEntries(formData));
  return apply(() =>
    input.change === "level"
      ? changeLevel(input.email, input.level)
      : removePerson(input.email),
  );
}
