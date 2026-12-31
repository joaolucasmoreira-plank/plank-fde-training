import { NonRetriableError } from "inngest";

import { customer } from "@/lib/customer";
import { requestProperties, trackAs } from "@/lib/analytics";
import { DocumentRecord, schemas, type Kind } from "@/lib/document-model";
import { saveDocument, toRequest } from "@/lib/documents";
import {
  classify,
  extract,
  fittingKind,
  UnfitDocumentError,
} from "@/lib/extract";
import { modelFor } from "@/lib/routing";
import { reviewReasons, withReasons } from "@/lib/rules";
import { fileOf, getItem, updateItem } from "@/lib/inbox";
import { notify } from "@/lib/notify";
import { getRequest } from "@/lib/requests/store";
import { adminEmails } from "@/lib/people";
import { heldRoles, reviewersOf } from "@/lib/roles";
import { withTrace } from "@/lib/tracing";

import { inngest } from "./client";
import { documentReceived, documentReviewed } from "./events";

// Day 17's pipeline as a durable workflow: tell the document's kind, read it,
// ask a reviewer when a field is doubtful or a rule flags one, then file the request with the
// record and tell the uploader. Each step reads the file from the inbox and
// writes its outcome to the item, and returns only a small, serializable
// result, since Inngest saves it to replay the run.

/** How long a doubtful document waits for a reviewer before it expires. */
export const reviewTimeout = "3d";

/** An inbox item, by id. Throws a NonRetriableError without one: a retry won't make it. */
async function itemOf(itemId: string) {
  const item = await getItem(itemId);
  if (!item) throw new NonRetriableError(`No inbox item ${itemId}.`);
  return item;
}

/** Where a run has ended: a later failure, such as the last notice's, doesn't undo it. */
const charged = { person: "workflow" };

const ended = new Set(["stored", "rejected", "expired"]);

/**
 * Marks the item failed with the error, once the run's retries are spent,
 * unless the run already ended it or there's no such item.
 */
export async function markFailed({
  event,
  error,
}: {
  event: { data: { event: { data: { itemId: string } } } };
  error: Error;
}): Promise<void> {
  const item = await getItem(event.data.event.data.itemId);
  if (!item || ended.has(item.status)) return;
  await updateItem(item.id, { status: "failed", error: error.message });
}

export const documentApproval = inngest.createFunction(
  {
    id: "document-approval",
    retries: 3,
    // One run per item: a second event for it within 24 hours starts none.
    idempotency: "event.data.itemId",
    triggers: [documentReceived],
    onFailure: markFailed,
  },
  async ({ event, step }) => {
    const { itemId } = event.data;

    // The kind, or null for a document of none: it's rejected here, with the
    // reason, and not retried, since asking again won't change the answer.
    // An item past received belongs to an earlier run, such as when a second
    // event for it comes after the 24 hours idempotency covers: this run
    // leaves it alone, except a refusal this step saved before the function
    // stopped: it goes on to tell the uploader, without asking the model again.
    // A reviewer's rejection has a kind and no error, so it stays alone.
    const kind: Kind | null | "taken" = await step.run("classify", async () => {
      const item = await itemOf(itemId);
      if (item.status === "rejected" && item.kind === null && item.error) {
        return null;
      }
      if (item.status !== "received") return "taken" as const;
      const file = await fileOf(itemId);
      try {
        return fittingKind(
          await withTrace(charged, () => classify(file, modelFor("triage"))),
        );
      } catch (error) {
        if (!(error instanceof UnfitDocumentError)) throw error;
        await updateItem(itemId, { status: "rejected", error: error.message });
        return null;
      }
    });

    if (kind === "taken") return { status: "skipped" };

    if (kind === null) {
      await step.run("notify", async () => {
        const item = await itemOf(itemId);
        await notify(
          item.uploader,
          `${customer.assistant} couldn't file "${item.name}": ${item.error}`,
          "/admin/inbox",
          `${itemId}:rejected`,
        );
      });
      return { status: "rejected" };
    }

    const read = await step.run("extract", async () => {
      const file = await fileOf(itemId);
      const {
        data,
        confidence,
        review: unsure,
      } = await withTrace(charged, () =>
        extract(file, schemas[kind], modelFor("extract")),
      );
      const review = withReasons(unsure, reviewReasons({ kind, data }));
      await updateItem(itemId, {
        status: "extracted",
        kind,
        data,
        confidence,
        review,
      });
      return { data, confidence, review };
    });

    let data: Record<string, unknown> = read.data;
    if (read.review.length > 0) {
      await step.run("ask-for-review", async () => {
        const admins = await adminEmails();
        const { emails } = reviewersOf(
          { kind, data },
          await heldRoles(admins),
          admins,
        );
        if (emails.length === 0) {
          throw new NonRetriableError(
            "Nobody can review it: there is no admin.",
          );
        }
        const item = await updateItem(itemId, { status: "awaiting_review" });
        const reasons = Object.values(reviewReasons({ kind, data }));
        for (const reviewer of emails) {
          await notify(
            reviewer,
            [
              `"${item.name}" needs a review. Check ${read.review.join(", ")}.`,
              ...reasons,
            ].join(" "),
            "/admin/inbox",
            `${itemId}:review:${reviewer}`,
          );
        }
      });

      const answer = await step.waitForEvent("review", {
        event: documentReviewed,
        match: "data.itemId",
        timeout: reviewTimeout,
      });

      if (answer === null || answer.data.decision === "reject") {
        const status = answer === null ? "expired" : "rejected";
        await step.run(answer === null ? "expire" : "reject", async () => {
          const item = await updateItem(itemId, { status });
          await notify(
            item.uploader,
            answer === null
              ? `"${item.name}" wasn't reviewed within 3 days, so it wasn't filed.`
              : `A reviewer rejected "${item.name}", so it wasn't filed.`,
            "/admin/inbox",
            `${itemId}:${status}`,
          );
        });
        return { status };
      }

      data = { ...data, ...answer.data.corrections };
    }

    const filed = await step.run("file", async () => {
      const item = await itemOf(itemId);
      // A retry of a step that filed finds the request on the item.
      const existing = item.requestId && (await getRequest(item.requestId));
      if (existing) {
        const { id, title, team } = existing;
        return { id, title, team };
      }
      // A correction can only change a field the kind has: the schema would
      // drop any other, so a misspelled one would be lost without a word.
      const unknown = Object.keys(data).filter(
        (field) => !(field in schemas[kind].shape),
      );
      if (unknown.length > 0) {
        throw new NonRetriableError(
          `The corrections name fields the ${kind} schema doesn't have: ${unknown.join(", ")}`,
        );
      }
      const record = DocumentRecord.safeParse({ kind, data });
      if (!record.success) {
        throw new NonRetriableError(
          `The corrected fields don't fit the ${kind} schema: ${record.error.issues
            .map(
              (issue) =>
                `${issue.path.join(".") || "record"}: ${issue.message}`,
            )
            .join("; ")}`,
        );
      }
      const { request, created } = await saveDocument(
        toRequest(record.data),
        {
          ...record.data,
          name: item.name,
          confidence: read.confidence,
          review: read.review,
        },
        { itemId },
      );
      // An overlapping attempt filed it first: it counts the event.
      if (created) {
        trackAs(itemId, "request_submitted", {
          ...requestProperties(request),
          channel: "inbox",
        });
      }
      const { id, title, team } = request;
      return { id, title, team };
    });

    await step.run("attach", async () => {
      // The record as filed: the corrections, checked by the schema.
      const record = DocumentRecord.parse({ kind, data });
      await updateItem(itemId, {
        status: "stored",
        data: record.data,
        requestId: filed.id,
        error: null,
      });
    });

    await step.run("notify", async () => {
      const item = await itemOf(itemId);
      await notify(
        item.uploader,
        `${customer.assistant} filed "${filed.title}" for ${filed.team}.`,
        `/requests/${filed.id}`,
        `${itemId}:filed`,
      );
    });

    return { status: "stored", requestId: filed.id };
  },
);
