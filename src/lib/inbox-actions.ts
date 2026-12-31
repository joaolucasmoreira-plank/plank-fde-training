"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { customer } from "@/lib/customer";
import { inngest } from "@/inngest/client";
import {
  documentReceived,
  documentReviewed,
  remindersRequested,
} from "@/inngest/events";
import { requireUser } from "@/lib/auth";
import { mediaTypes, type MediaType } from "@/lib/extract";
import { discard, getItem, receive, type InboxItem } from "@/lib/inbox";
import { adminEmails } from "@/lib/people";
import { heldRoles, reviewersOf } from "@/lib/roles";
import { maxInboxFiles, maxUploadBytes, type UploadState } from "@/lib/upload";

// The inbox page's actions (/admin/inbox). Each checks for an admin before it
// reads or sends anything. The workflows do the work: an action only stores
// the files or sends the event that starts or answers a run.

const page = "/admin/inbox";

/**
 * Puts up to 10 PDFs or images in the inbox and starts a document-approval
 * run for each, in one send. Returns before any model call. When the engine
 * can't be told, the items just stored are deleted, so no file waits for a
 * run that will never come.
 */
export async function uploadDocuments(
  _previous: UploadState,
  formData: FormData,
): Promise<UploadState> {
  const { email } = await requireUser(page, "admin");

  const files = formData.getAll("documents");
  if (
    files.length === 0 ||
    files.some((file) => !(file instanceof File) || file.size === 0)
  ) {
    return { error: "Choose the documents to upload." };
  }
  if (files.length > maxInboxFiles) {
    return { error: `Choose at most ${maxInboxFiles} documents at a time.` };
  }
  const documents = files as File[];
  if (
    documents.some(
      (file) => !(mediaTypes as readonly string[]).includes(file.type),
    )
  ) {
    return { error: "Choose PDFs, or PNG, JPEG or WebP images." };
  }
  if (
    documents.reduce((total, file) => total + file.size, 0) > maxUploadBytes
  ) {
    return {
      error: "These files come to over 4 MB. Upload fewer at a time.",
    };
  }

  const stored: InboxItem[] = [];
  try {
    for (const file of documents) {
      stored.push(
        await receive({
          name: file.name,
          uploader: email,
          mediaType: file.type as MediaType,
          data: new Uint8Array(await file.arrayBuffer()),
        }),
      );
    }
    await inngest.send(
      stored.map(({ id, name }) =>
        documentReceived.create({ itemId: id, name }),
      ),
    );
  } catch (error) {
    // Only the error's type: its message could hold a file's name.
    console.error(
      "Starting the inbox's runs failed:",
      error instanceof Error ? error.name : typeof error,
    );
    const ids = stored.map(({ id }) => id);
    try {
      await discard(ids);
    } catch {
      // Only the ids, for the same reason.
      console.error("Discarding the inbox items failed; left behind:", ids);
    }
    return {
      error: `${customer.assistant} couldn't start reading these documents. Try again.`,
    };
  }
  refresh();
  return {};
}

const decision = z.object({
  id: z.uuid(),
  decision: z.enum(["approve", "reject"]),
});

/**
 * Answers a run that waits for a review, with the reviewer's decision and no
 * corrections. The id and the decision come from the browser, so they're
 * checked, the item must be waiting for one, and the admin must be one of its
 * reviewers.
 */
export async function reviewDocument(
  _previous: UploadState,
  formData: FormData,
): Promise<UploadState> {
  const { email } = await requireUser(page, "admin");

  const parsed = decision.safeParse({
    id: formData.get("id"),
    decision: formData.get("decision"),
  });
  if (!parsed.success)
    return { error: `That isn't a decision ${customer.assistant} takes.` };
  const item = await getItem(parsed.data.id);
  if (item?.status !== "awaiting_review") {
    return { error: "This document isn't waiting for a review." };
  }
  const admins = await adminEmails();
  const { emails, role } = reviewersOf(item, await heldRoles(admins), admins);
  if (!emails.includes(email)) {
    return { error: `Only the ${role} can decide on this document.` };
  }

  try {
    await inngest.send(
      documentReviewed.create({
        itemId: item.id,
        decision: parsed.data.decision,
        corrections: {},
      }),
    );
  } catch (error) {
    console.error("Sending a review failed:", reasonOf(error));
    return {
      error: `${customer.assistant} couldn't send this decision. Try again.`,
    };
  }
  refresh();
  return {};
}

/** Runs the morning reminders now. */
export async function runReminders(): Promise<UploadState> {
  await requireUser(page, "admin");
  try {
    await inngest.send(remindersRequested.create({}));
  } catch (error) {
    console.error("Starting the reminders failed:", reasonOf(error));
    return {
      error: `${customer.assistant} couldn't start the reminders. Try again.`,
    };
  }
  refresh();
  return {};
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
