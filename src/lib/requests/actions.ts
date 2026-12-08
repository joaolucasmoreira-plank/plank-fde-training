"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { track } from "@/lib/analytics";

import { requestInputSchema, statuses, type Status } from "./model";
import {
  createRequest,
  deleteRequest as removeRequest,
  updateRequest,
  updateRequestStatus,
} from "./store";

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

  const request = await createRequest(form.input);
  await track("request_submitted", {
    requestId: request.id,
    team: request.team,
    priority: request.priority,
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
  await updateRequest(id, form.input);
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
  const request = await updateRequestStatus(parsed.data.id, parsed.data.status);
  if (request) {
    await track("request_status_changed", {
      requestId: request.id,
      team: request.team,
      status: request.status,
    });
  }
  refresh();
}

/**
 * Deletes a request for good, then opens the list. Meant to be bound to the
 * request's id for a form. A request that's already gone leads to the list
 * too.
 */
export async function deleteRequest(id: string): Promise<void> {
  // The bound id still comes from the browser, so check it.
  if (!z.uuid().safeParse(id).success) throw new Error("Invalid request id.");

  const request = await removeRequest(id);
  if (request) {
    await track("request_deleted", {
      requestId: request.id,
      team: request.team,
      status: request.status,
    });
  }
  redirect("/requests");
}
