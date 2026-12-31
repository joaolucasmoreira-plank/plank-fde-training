"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { requireUser } from "@/lib/auth";
import { AccessLevel, PeopleError } from "@/lib/people";
import {
  addService,
  changeServiceLevel,
  issueKey,
  KeyDays,
  NewService,
  removeService,
  revokeKey,
  ServiceName,
} from "@/lib/services";

// The actions of the services on the users page (/admin/users). Each checks
// for an admin before it reads or changes anything.

const page = "/admin/users";

/** A new key, which only the answer that made it ever holds. */
export type Issued = { service: string; key: string };

/** What the forms that make a key show after it. */
export type KeyFormState = {
  issued?: Issued;
  error?: string;
  /** The service whose form failed. Without one, it's the form that adds. */
  service?: string;
  /** What was typed in the form that adds. */
  values?: { name: string; level: string };
  /** How many services this form has added, so it starts over after each. */
  added?: number;
};

const messages = (error: z.ZodError) =>
  error.issues.map(({ message }) => message).join(" ");

/** Makes a key: for a new service, which it adds, or for the one in `service`. */
export async function makeKey(
  { added = 0 }: KeyFormState,
  formData: FormData,
): Promise<KeyFormState> {
  const user = await requireUser(page, "admin");
  const read = (name: string) => String(formData.get(name) ?? "");
  const service = formData.has("service") ? read("service") : undefined;
  const values = { name: read("name"), level: read("level") };
  const refuse = (error: string): KeyFormState =>
    service === undefined
      ? { error, values, added }
      : { error, service, added };

  const days = KeyDays.safeParse(
    read("expiry") === "custom" ? read("days").trim() : read("expiry"),
  );
  try {
    if (service !== undefined) {
      if (!days.success) return refuse(messages(days.error));
      const key = await issueKey(service, days.data, user.email);
      refresh();
      return { issued: { service, key }, added };
    }
    const parsed = NewService.safeParse(values);
    if (!parsed.success) return refuse(messages(parsed.error));
    if (!days.success) return refuse(messages(days.error));
    const key = await addService(parsed.data, days.data, user.email);
    refresh();
    return { issued: { service: parsed.data.name, key }, added: added + 1 };
  } catch (error) {
    if (!(error instanceof PeopleError)) throw error;
    return refuse(error.message);
  }
}

const Change = z.discriminatedUnion("change", [
  z.object({
    change: z.literal("level"),
    service: ServiceName,
    level: AccessLevel,
  }),
  z.object({ change: z.literal("remove"), service: ServiceName }),
  z.object({ change: z.literal("revoke"), key: z.uuid() }),
]);

/** Changes a service's level, removes it, or revokes one of its keys. */
export async function changeService(
  _previous: { error?: string },
  formData: FormData,
): Promise<{ error?: string }> {
  await requireUser(page, "admin");
  // A row sends only what this accepts, so anything else throws.
  const input = Change.parse(Object.fromEntries(formData));
  try {
    if (input.change === "level") {
      await changeServiceLevel(input.service, input.level);
    } else if (input.change === "remove") {
      await removeService(input.service);
    } else {
      await revokeKey(input.key);
    }
  } catch (error) {
    if (!(error instanceof PeopleError)) throw error;
    return { error: error.message };
  }
  refresh();
  return {};
}
