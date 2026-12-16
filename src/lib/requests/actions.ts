"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { requestProperties, track } from "@/lib/analytics";
import { requireUser } from "@/lib/auth";
import { chatModel } from "@/lib/chat";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { investigate, pageInvestigationTime } from "@/lib/investigate";
import {
  investigationLimit,
  minutesToWait,
  requestCreationLimit,
  takeRateLimit,
} from "@/lib/rate-limit";
import { costOf } from "@/lib/providers";
import { investigationQuestion, saveReport } from "@/lib/reports";

import { requestInputSchema, statuses, type Status } from "./model";
import {
  createRequest,
  deleteRequest as removeRequest,
  getRequest,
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
  await track("request_submitted", {
    ...requestProperties(saved.value),
    channel: "form",
  });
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

export type InvestigateState = {
  /** Why the last investigation saved no report; the page keeps the one it shows. */
  error?: string;
};

/**
 * Has the research analyst investigate a request, its title and details as
 * the question, then saves the report and re-renders the page to show it.
 * Meant to be bound to the request's id for the Research section's form.
 * Counts against the investigation limit before any model runs. A failure,
 * or a run stopped by a limit before the analyst wrote its report, saves
 * nothing and gives back a message, so the page keeps its last report.
 */
export async function investigateRequest(
  id: string,
): Promise<InvestigateState> {
  // The bound id still comes from the browser, so check it.
  if (!z.uuid().safeParse(id).success) throw new Error("Invalid request id.");
  const user = await requireUser(`/requests/${id}`);

  try {
    const limit = await takeRateLimit(investigationLimit, user.email);
    if (!limit.allowed) {
      return {
        error: `You've run too many investigations. Try again in ${minutesToWait(limit.retryAfter)}.`,
      };
    }

    const request = await getRequest(id);
    if (!request) return { error: "This request no longer exists." };

    const question = investigationQuestion(request);
    // Every model call that answered, so a run that throws partway still
    // counts what it spent.
    let spent = 0;
    const spend = (dollars: number) =>
      track("request_investigated", { ...requestProperties(request), dollars });
    let investigation;
    try {
      investigation = await investigate(
        question,
        { analyst: chatModel(), specialist: chatModel("small") },
        {
          limits: { time: pageInvestigationTime },
          onSpend: (model, usage) => {
            spent += costOf(model, usage);
          },
        },
      );
    } catch (error) {
      if (spent > 0) await spend(spent);
      throw error;
    }
    // Sent before the save, so what was spent is counted even if it fails.
    // A call billed after the run ended counts here, though not in its total.
    await spend(Math.max(spent, investigation.total.dollars));
    if (investigation.report === undefined) {
      return {
        error: `The investigation stopped (${investigation.stopped}) before it wrote a report. Try again.`,
      };
    }
    await saveReport(id, {
      question,
      report: investigation.text,
      findings: investigation.findings,
      dollars: investigation.total.dollars,
    });
  } catch (error) {
    console.error(`Investigating request ${id} failed:`, reasonOf(error));
    return { error: "The investigation failed. Try again." };
  }
  refresh();
  return {};
}
