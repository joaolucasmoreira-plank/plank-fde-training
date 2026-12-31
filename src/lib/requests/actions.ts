"use server";

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";

import { customer } from "@/lib/customer";
import { requestProperties, track } from "@/lib/analytics";
import { requireUser } from "@/lib/auth";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { ingest } from "@/lib/documents";
import {
  BadAnswerError,
  mediaTypes,
  UnfitDocumentError,
  type MediaType,
} from "@/lib/extract";
import { investigate, pageInvestigationTime } from "@/lib/investigate";
import {
  chatReplyLimit,
  investigationLimit,
  minutesToWait,
  recordingLimit,
  requestCreationLimit,
  takeRateLimit,
} from "@/lib/rate-limit";
import type { Usage } from "@/lib/models";
import { costOf } from "@/lib/providers";
import { modelFor } from "@/lib/routing";
import { getRecording, saveRecording } from "@/lib/recordings";
import { withTrace } from "@/lib/tracing";
import { maxUploadBytes, type UploadState } from "@/lib/upload";
import { investigationQuestion, saveReport } from "@/lib/reports";
import {
  askRecording,
  describeFrames,
  duration,
  extractFrames,
  pageRecordingTime,
  summarize,
} from "@/lib/video";

import { statuses, type Status } from "./model";
import { requestInputSchema } from "./schemas";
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
const unavailable = `${customer.assistant} can't save right now. Try again.`;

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
  const user = await requireUser("/requests/new", "agent");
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
  await requireUser(`/requests/${id}/edit`, "agent");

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
  await requireUser(`/requests/${parsed.data.id}`, "agent");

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
  await requireUser(`/requests/${id}`, "agent");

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
 * Investigates a request, its title and details as the question, then saves the report and re-renders the page to show it.
 * Meant to be bound to the request's id for the Research section's form.
 * Counts against the investigation limit before any model runs. A failure,
 * or a run stopped by a limit before it wrote its report, saves
 * nothing and gives back a message, so the page keeps its last report.
 */
export async function investigateRequest(
  id: string,
): Promise<InvestigateState> {
  // The bound id still comes from the browser, so check it.
  if (!z.uuid().safeParse(id).success) throw new Error("Invalid request id.");
  const user = await requireUser(`/requests/${id}`, "agent");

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
      investigation = await withTrace({ person: user.email }, () =>
        investigate(question, modelFor("research"), {
          level: user.level,
          limits: { time: pageInvestigationTime },
          reader: { person: user.email, keepAlive: after },
          onSpend: (model, usage) => {
            spent += costOf(model, usage);
          },
        }),
      );
    } catch (error) {
      if (spent > 0) await spend(spent);
      throw error;
    }
    // Sent before the save, so what was spent is counted even if it fails.
    // A call billed after the run ended counts here, though not in its total.
    await spend(Math.max(spent, investigation.usage.dollars));
    if (investigation.report === undefined) {
      return {
        error: `The investigation stopped (${investigation.stopped}) before it wrote a report. Try again.`,
      };
    }
    await saveReport(id, {
      question,
      report: investigation.text,
      findings: investigation.findings,
      dollars: investigation.usage.dollars,
    });
  } catch (error) {
    console.error(`Investigating request ${id} failed:`, reasonOf(error));
    return { error: "The investigation failed. Try again." };
  }
  refresh();
  return {};
}

/** Why the last recording wasn't attached, if it wasn't. */
export type AttachRecordingState = UploadState;

/**
 * Reads a video uploaded from a request's page and saves what it shows: a
 * note on each frame and the timeline merged from them, never the video.
 * Meant to be bound to the request's id for the Recordings section's form,
 * whose file field is `recording`. Counts against the recording limit
 * before ffmpeg or any model runs. The upload is written to a temporary
 * folder for ffmpeg to read, and the folder is removed however it ends.
 * Reading, ffmpeg and model calls together, stops at `pageRecordingTime`.
 */
export async function attachRecording(
  id: string,
  _previous: AttachRecordingState,
  formData: FormData,
): Promise<AttachRecordingState> {
  // The bound id still comes from the browser, so check it.
  if (!z.uuid().safeParse(id).success) throw new Error("Invalid request id.");
  const user = await requireUser(`/requests/${id}`, "agent");

  const file = formData.get("recording");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Choose a video to attach." };
  }
  if (file.size > maxUploadBytes) {
    return { error: "That recording is over 4 MB. Attach a shorter one." };
  }

  let dir: string | undefined;
  // Set only while the recording is being read, so a save that fails later
  // isn't reported as a read that took too long.
  let deadline: AbortSignal | undefined;
  try {
    const limit = await takeRateLimit(recordingLimit, user.email);
    if (!limit.allowed) {
      return {
        error: `You've attached too many recordings. Try again in ${minutesToWait(limit.retryAfter)}.`,
      };
    }

    const request = await getRequest(id);
    if (!request) return { error: "This request no longer exists." };

    dir = await mkdtemp(path.join(tmpdir(), "recording-"));
    // A name of our own, so the uploaded one never reaches the file system.
    const video = path.join(dir, "upload");
    await writeFile(video, Buffer.from(await file.arrayBuffer()));
    const signal = AbortSignal.timeout(pageRecordingTime);
    deadline = signal;
    let read;
    try {
      read = await Promise.all([
        extractFrames(video, { signal }),
        duration(video, { signal }),
      ]);
    } catch (error) {
      if (signal.aborted) throw error;
      console.error(
        `ffmpeg couldn't read a recording on ${id}:`,
        reasonOf(error),
      );
      return {
        error: `${customer.assistant} couldn't read this file as a video.`,
      };
    }
    const [frames, length] = read;

    // Some browser recordings don't store their length: the last frame's
    // time is the closest the frames tell.
    const seconds = length ?? frames[frames.length - 1].at;

    const model = modelFor("read");
    // Every model call that answered, so a run that throws partway still
    // counts what it spent.
    const spent: Usage[] = [];
    const cost = () =>
      spent.reduce((sum, usage) => sum + costOf(usage.model, usage), 0);
    try {
      const { scenes, summary } = await withTrace(
        { person: user.email },
        async () => {
          const scenes = await describeFrames(frames, model, spent, { signal });
          return {
            scenes,
            summary: await summarize(scenes, model, spent, { signal }),
          };
        },
      );
      deadline = undefined;
      await saveRecording(id, {
        name: file.name.trim().slice(0, 200) || "Recording",
        seconds,
        scenes,
        summary,
      });
    } catch (error) {
      const dollars = cost();
      if (dollars > 0) {
        // The failure that came first is the one the person reads.
        await track("recording_failed", {
          ...requestProperties(request),
          seconds,
          dollars,
        }).catch((trackError) =>
          console.error(
            `Tracking a failed recording on ${id} failed:`,
            reasonOf(trackError),
          ),
        );
      }
      throw error;
    }
    // The recording is saved: a failure to count it isn't the person's.
    await track("recording_attached", {
      ...requestProperties(request),
      seconds,
      dollars: cost(),
    }).catch((trackError) =>
      console.error(
        `Tracking a recording attached to ${id} failed:`,
        reasonOf(trackError),
      ),
    );
  } catch (error) {
    console.error(`Attaching a recording to ${id} failed:`, reasonOf(error));
    if (deadline?.aborted) {
      return { error: "That recording took too long to read." };
    }
    return {
      error: `${customer.assistant} couldn't read the recording. Try again.`,
    };
  } finally {
    if (dir) {
      try {
        await rm(dir, { recursive: true, force: true });
      } catch (error) {
        console.error(
          `Removing the folder of a recording on ${id} failed:`,
          reasonOf(error),
        );
      }
    }
  }
  refresh();
  return {};
}

/** Why the last document filed no request, if it didn't. */
export type SubmitDocumentState = UploadState;

/**
 * Files a request from a document uploaded on the new-request page, under
 * `document`: a PDF or an image of at most 4 MB. WorkBot tells its kind,
 * reads it and files the request, then opens it. Counts against the limit
 * shared with the form and POST /api/requests, once the file is valid.
 */
export async function submitDocument(
  _previous: SubmitDocumentState,
  formData: FormData,
): Promise<SubmitDocumentState> {
  const user = await requireUser("/requests/new", "agent");

  const file = formData.get("document");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Choose a document to file." };
  }
  if (!(mediaTypes as readonly string[]).includes(file.type)) {
    return { error: "Choose a PDF, or a PNG, JPEG or WebP image." };
  }
  if (file.size > maxUploadBytes) {
    return { error: "That file is over 4 MB. Choose a smaller one." };
  }

  let id: string;
  try {
    const limit = await takeRateLimit(requestCreationLimit, user.email);
    if (!limit.allowed) {
      return {
        error: `You've filed too many requests. Try again in ${minutesToWait(limit.retryAfter)}.`,
      };
    }
    const { request } = await withTrace({ person: user.email }, async () =>
      ingest(
        {
          kind: "file",
          data: new Uint8Array(await file.arrayBuffer()),
          mediaType: file.type as MediaType,
        },
        file.name,
        { triage: modelFor("triage"), extract: modelFor("extract") },
      ),
    );
    await track("request_submitted", {
      ...requestProperties(request),
      channel: "document",
    });
    id = request.id;
  } catch (error) {
    if (error instanceof UnfitDocumentError) return { error: error.message };
    if (error instanceof BadAnswerError) {
      console.error("WorkBot couldn't read a document:", error.message);
      return {
        error: `${customer.assistant} couldn't read this document. Try another.`,
      };
    }
    console.error("Filing a request from a document failed:", reasonOf(error));
    return {
      error: `${customer.assistant} couldn't file this document. Try again.`,
    };
  }
  redirect(`/requests/${id}`);
}

export type AskRecordingState = {
  question?: string;
  answer?: string;
  error?: string;
};

const questionSchema = z.string().trim().min(1).max(500);

/**
 * Answers a question about a recording from its saved frame notes, in one
 * text call, without the video. Meant to be bound to the recording's id for
 * its question box, whose field is `question`.
 */
export async function askAboutRecording(
  recordingId: string,
  _previous: AskRecordingState,
  formData: FormData,
): Promise<AskRecordingState> {
  if (!z.uuid().safeParse(recordingId).success) {
    throw new Error("Invalid recording id.");
  }
  const user = await requireUser("/requests", "agent");

  const question = questionSchema.safeParse(formData.get("question"));
  if (!question.success) {
    return { error: "Ask a question of up to 500 characters." };
  }
  try {
    const recording = await getRecording(recordingId);
    if (!recording) return { error: "This recording no longer exists." };
    const limit = await takeRateLimit(chatReplyLimit, user.email);
    if (!limit.allowed) {
      return {
        question: question.data,
        error: `You've asked too many questions. Try again in ${minutesToWait(limit.retryAfter)}.`,
      };
    }
    const answer = await withTrace({ person: user.email }, () =>
      askRecording(recording.scenes, question.data, modelFor("read"), []),
    );
    return { question: question.data, answer };
  } catch (error) {
    console.error(
      `Asking about recording ${recordingId} failed:`,
      reasonOf(error),
    );
    return {
      question: question.data,
      error: `${customer.assistant} couldn't answer. Try again.`,
    };
  }
}
