"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { requireAdmin, requireUser } from "@/lib/auth";
import { customer } from "@/lib/customer";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { entities } from "@/lib/entities";
import { inputSchema, pagePath } from "@/lib/entity";
import { addRecord } from "@/lib/entity-store";
import { minutesToWait } from "@/lib/wait";

export type EntityFormState = {
  /** One message per field that failed. */
  errors?: Record<string, string>;
  /** What was typed, so the form can show it again. */
  values?: Record<string, string>;
  /** A problem with the whole form, such as too many records lately. */
  formError?: string;
  /** The id of the record it just added. */
  added?: string;
};

/**
 * Adds a record from an entity's form, then shows it in the list. Meant to be
 * bound to the entity's plural name.
 */
export async function submitRecord(
  plural: string,
  previous: EntityFormState,
  formData: FormData,
): Promise<EntityFormState> {
  // The bound name still comes from the browser, so check it.
  const entity = entities.find((one) => one.plural === plural);
  if (!entity) throw new Error("There is no such entity.");
  const require = entity.access === "admin" ? requireAdmin : requireUser;
  const user = await require(pagePath(entity));

  // A field left empty isn't sent, so its default applies.
  const values: Record<string, string> = {};
  for (const { name } of entity.fields) {
    const value = formData.get(`field-${name}`);
    if (typeof value !== "string" || !value.trim()) continue;
    // Browsers send a line break as 2 characters; maxLength counts it as one.
    values[name] = value.replace(/\r\n/g, "\n");
  }
  // Kept, so the form stays as it is until a record is added.
  const { added } = previous;
  const parsed = inputSchema(entity).safeParse(values);
  if (!parsed.success) {
    const { fieldErrors } = z.flattenError(parsed.error);
    const errors = Object.fromEntries(
      Object.entries(fieldErrors).map(([name, messages]) => [
        name,
        messages?.[0] ?? "",
      ]),
    );
    return { errors, values, added };
  }

  try {
    const saved = await addRecord(entity, parsed.data, user.email);
    if (!saved.ok) {
      const formError = `You've added too many records. Try again in ${minutesToWait(saved.retryAfter)}.`;
      return { values, formError, added };
    }
    refresh();
    return { added: saved.record.id };
  } catch (error) {
    if (!databaseUnavailable(error)) throw error;
    console.error(
      "An entity's form couldn't reach the database:",
      reasonOf(error),
    );
    const formError = `${customer.assistant} can't save right now. Try again.`;
    return { values, formError, added };
  }
}
