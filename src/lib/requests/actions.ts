"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { requestProperties, track } from "@/lib/analytics";
import { requireUser } from "@/lib/auth";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import {
  minutesToWait,
  requestCreationLimit,
  takeRateLimit,
} from "@/lib/rate-limit";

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
  /** A problem with the whole form, such as too many requests lately. */
  formError?: string;
};

/** The fields as a request to save, or a message per field that is invalid. */
function parseRequest(
  values: unknown,
):
  | { ok: true; input: z.output<typeof requestInputSchema> }
  | { ok: false; errors: Partial<Record<Field, string>> } {
  const parsed = requestInputSchema.safeParse(values);
  if (parsed.success) return { ok: true, input: parsed.data };

  const { fieldErrors } = z.flattenError(parsed.error);
  const errors: Partial<Record<Field, string>> = {};
  for (const field of fields) {
    const message = fieldErrors[field]?.[0];
    if (message) errors[field] = message;
  }
  return { ok: false, errors };
}

/**
 * The form's fields, or the state to send back if any of them is invalid.
 * Either way, what was typed, to show again.
 */
function readForm(formData: FormData):
  | {
      ok: true;
      input: z.output<typeof requestInputSchema>;
      values: Partial<Record<Field, string>>;
    }
  | { ok: false; state: SubmitRequestState } {
  const values: Partial<Record<Field, string>> = {};
  for (const field of fields) {
    const value = formData.get(field);
    // Browsers send textarea line breaks as CRLF; count each as one
    // character, as the textarea's maxLength does.
    if (typeof value === "string") values[field] = value.replace(/\r\n/g, "\n");
  }

  const parsed = parseRequest(values);
  if (parsed.ok) return { ok: true, input: parsed.input, values };
  return { ok: false, state: { errors: parsed.errors, values } };
}

/** Shown on the form when the database doesn't answer. */
const unavailable = "WorkBot can't save right now. Try again.";

/**
 * Runs a read or write on the database for a form. When the database doesn't
 * answer, logs the reason on the server and gives the form state to send
 * back instead: what was typed, and a message that keeps the reason out. Any
 * other error is a bug, so it's rethrown and ends on the error page.
 */
async function forForm<T>(
  values: Partial<Record<Field, string>>,
  work: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; state: SubmitRequestState }> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    if (!databaseUnavailable(error)) throw error;
    console.error(
      "The request form couldn't reach the database:",
      reasonOf(error),
    );
    return { ok: false, state: { values, formError: unavailable } };
  }
}

/**
 * Files a valid request for this person: counts it against the limit shared
 * with POST /api/requests, saves it and tracks it. Gives back the request, or
 * the form state to send back when it can't be filed.
 */
async function file(
  email: string,
  input: z.output<typeof requestInputSchema>,
  values: Partial<Record<Field, string>>,
) {
  const counted = await forForm(values, () =>
    takeRateLimit(requestCreationLimit, email),
  );
  if (!counted.ok) return counted;
  const limit = counted.value;
  if (!limit.allowed) {
    return {
      ok: false as const,
      state: {
        values,
        formError: `You've filed too many requests. Try again in ${minutesToWait(limit.retryAfter)}.`,
      },
    };
  }

  const saved = await forForm(values, () => createRequest(input));
  if (!saved.ok) return saved;
  await track("request_submitted", requestProperties(saved.value));
  return saved;
}

export async function submitRequest(
  _previous: SubmitRequestState,
  formData: FormData,
): Promise<SubmitRequestState> {
  const user = await requireUser("/requests/new");
  const form = readForm(formData);
  if (!form.ok) return form.state;

  // Counted only once the form is valid.
  const filed = await file(user.email, form.input, form.values);
  if (!filed.ok) return filed.state;
  redirect("/requests");
}

/** What fileRequest gives back to a generated form. */
export type FileRequestResult =
  | { ok: true }
  | {
      ok: false;
      /** One message per field that failed. */
      errors?: Partial<Record<Field, string>>;
      /** A problem with the whole form, such as too many requests lately. */
      formError?: string;
    };

/**
 * Files a request from a form on a generated page (the submit_request
 * action), with the same checks, limit and tracking as the request form. The
 * params come from the page, which a model wrote, so they are checked like
 * any other input. Stays on the page instead of opening the list.
 */
export async function fileRequest(params: unknown): Promise<FileRequestResult> {
  const user = await requireUser("/dashboards");
  const parsed = parseRequest(params);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };

  const filed = await file(user.email, parsed.input, {});
  if (!filed.ok) return { ok: false, formError: filed.state.formError };
  return { ok: true };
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
  await requireUser(`/requests/${id}/edit`);

  const form = readForm(formData);
  if (!form.ok) return form.state;

  // A request that no longer exists opens as the not-found page.
  const saved = await forForm(form.values, () => updateRequest(id, form.input));
  if (!saved.ok) return saved.state;
  const request = saved.value;
  if (request) await track("request_edited", requestProperties(request));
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
  await requireUser(`/requests/${parsed.data.id}`);

  // A request that no longer exists re-renders as the not-found page.
  const request = await updateRequestStatus(parsed.data.id, parsed.data.status);
  if (request) {
    await track("request_status_changed", requestProperties(request));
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
  await requireUser(`/requests/${id}`);

  const request = await removeRequest(id);
  if (request) {
    await track("request_deleted", requestProperties(request));
  }
  redirect("/requests");
}
