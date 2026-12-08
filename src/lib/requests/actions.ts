"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { logActivity } from "@/lib/posthog-logger";
import { captureServerEvent } from "@/lib/posthog-server";

import { requestInputSchema, statuses, type Status } from "./model";
import { createRequest, updateRequest, updateRequestStatus } from "./store";

const fields = ["title", "details", "team", "priority"] as const;

type Field = (typeof fields)[number];

export type SubmitRequestState = {
  /** One message per field that failed; only these reach the browser. */
  errors?: Partial<Record<Field, string>>;
  /** What was typed, so the form can show it again. */
  values?: Partial<Record<Field, string>>;
};

/** The form's fields, or the state to send back if any of them is invalid. */
function readForm(
  formData: FormData,
):
  | { ok: true; input: z.output<typeof requestInputSchema> }
  | { ok: false; state: SubmitRequestState } {
  const values: Partial<Record<Field, string>> = {};
  for (const field of fields) {
    const value = formData.get(field);
    // Browsers send textarea line breaks as CRLF; count each as one
    // character, as the textarea's maxLength does.
    if (typeof value === "string") values[field] = value.replace(/\r\n/g, "\n");
  }

  const parsed = requestInputSchema.safeParse(values);
  if (parsed.success) return { ok: true, input: parsed.data };

  const { fieldErrors } = z.flattenError(parsed.error);
  const errors: SubmitRequestState["errors"] = {};
  for (const field of fields) {
    const message = fieldErrors[field]?.[0];
    if (message) errors[field] = message;
  }
  return { ok: false, state: { errors, values } };
}

export async function submitRequest(
  _previous: SubmitRequestState,
  formData: FormData,
): Promise<SubmitRequestState> {
  const form = readForm(formData);
  if (!form.ok) return form.state;

  const created = await createRequest(form.input);
  await captureServerEvent("request_submitted", {
    request_id: created.id,
    team: created.team,
    priority: created.priority,
    source: "form",
  });
  logActivity("Request created through the form", {
    request_id: created.id,
    team: created.team,
    priority: created.priority,
  });
  redirect("/requests");
}

/**
 * Saves new title, details, team and priority for a request, then opens it.
 * Meant to be bound to the request's id for the edit form. Its status and
 * filing date don't change.
 */
export async function editRequest(
  id: string,
  _previous: SubmitRequestState,
  formData: FormData,
): Promise<SubmitRequestState> {
  // The bound id still comes from the browser, so check it.
  if (!z.uuid().safeParse(id).success) throw new Error("Invalid request id.");

  const form = readForm(formData);
  if (!form.ok) return form.state;

  // A request that no longer exists opens as the not-found page.
  const updated = await updateRequest(id, form.input);
  if (updated) {
    await captureServerEvent("request_edited", {
      request_id: updated.id,
      team: updated.team,
      priority: updated.priority,
      status: updated.status,
    });
  }
  redirect(`/requests/${id}`);
}

const statusChangeSchema = z.object({
  id: z.uuid(),
  status: z.enum(statuses),
});

/**
 * Moves a request to another status, then re-renders the current page so it
 * shows the change. Meant to be bound to an id and a status for a form.
 */
export async function changeStatus(id: string, status: Status): Promise<void> {
  // Bound arguments still come from the browser, so check them.
  const parsed = statusChangeSchema.safeParse({ id, status });
  if (!parsed.success) throw new Error("Invalid status change.");

  // A request that no longer exists re-renders as the not-found page.
  const changed = await updateRequestStatus(parsed.data.id, parsed.data.status);
  if (changed) {
    await captureServerEvent("request_status_changed", {
      request_id: changed.id,
      status: changed.status,
      team: changed.team,
      priority: changed.priority,
    });
    logActivity("Request status changed", {
      request_id: changed.id,
      status: changed.status,
    });
  }
  refresh();
}
