import { FileText } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";

import { customer } from "@/lib/customer";
import { inline, labelOf } from "@/components/document-fields";
import { FileUpload } from "@/components/file-upload";
import {
  InboxRefresh,
  RemindersButton,
  ReviewButtons,
} from "@/components/inbox-controls";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { UtcTime } from "@/components/utc-time";
import { requireUser } from "@/lib/auth";
import type { Kind } from "@/lib/document-model";
import { listInbox, type InboxItem } from "@/lib/inbox";
import { uploadDocuments } from "@/lib/inbox-actions";
import type { InboxStatus } from "@/lib/inbox-options";
import { latestNotifications } from "@/lib/notify";
import { adminEmails } from "@/lib/people";
import { heldRoles, reviewersOf, type HeldRole } from "@/lib/roles";
import { reviewReasons } from "@/lib/rules";
import { maxInboxFiles } from "@/lib/upload";

/** The fields to check, each with the value WorkBot read, so a reviewer can judge it. */
function ToCheck({ item }: { item: InboxItem }) {
  if (!item.review?.length) return "—";
  const reasons = reviewReasons(item);
  return (
    <ul className="space-y-0.5">
      {item.review.map((field) => (
        <li key={field} className="break-words">
          <span className="text-muted-foreground">{labelOf(field)}:</span>{" "}
          {inline(item.data?.[field])}
          {reasons[field] && (
            <span className="block text-muted-foreground">
              {reasons[field]}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Approve and Reject for a reviewer of the item, and who it waits for to anyone else. */
function Review({
  item,
  email,
  held,
  admins,
}: {
  item: InboxItem;
  email: string;
  held: HeldRole[];
  admins: string[];
}) {
  const { emails, role } = reviewersOf(item, held, admins);
  if (emails.includes(email))
    return <ReviewButtons id={item.id} assistant={customer.assistant} />;
  return <p className="text-muted-foreground">Waiting for the {role}</p>;
}

/** Each status's label and badge colours. */
export const inboxStatusDisplay: Record<
  InboxStatus,
  { label: string; badgeClass: string }
> = {
  received: { label: "Received", badgeClass: "" },
  extracted: {
    label: "Reading",
    badgeClass:
      "border-blue-600/20 bg-blue-500/10 text-blue-700 dark:text-blue-400",
  },
  awaiting_review: {
    label: "Needs review",
    badgeClass:
      "border-amber-600/20 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  },
  stored: {
    label: "Filed",
    badgeClass:
      "border-green-600/20 bg-green-500/10 text-green-700 dark:text-green-400",
  },
  rejected: {
    label: "Rejected",
    badgeClass: "border-destructive/20 bg-destructive/10 text-destructive",
  },
  expired: { label: "Expired", badgeClass: "text-muted-foreground" },
  failed: {
    label: "Failed",
    badgeClass: "border-destructive/20 bg-destructive/10 text-destructive",
  },
};

const kindLabels: Record<Kind, string> = {
  invoice: "Invoice",
  email: "Email",
  letter: "Letter",
  job: "Job posting",
};

/** The statuses a run is still moving, without waiting for anyone. */
const running = new Set<InboxStatus>(["received", "extracted"]);

/**
 * The inbox: an upload button, a row per document, newest first, with its
 * kind, status, fields to check and when it last changed, then the outbox.
 * Refreshes itself while a document is being read. Admins only: anyone else
 * goes to sign in, or gets the not-found page.
 */
export async function Inbox() {
  const { email } = await requireUser("/admin/inbox", "admin");
  await connection();
  const admins = await adminEmails();
  const [items, outbox, held] = await Promise.all([
    listInbox(),
    latestNotifications(),
    heldRoles(admins),
  ]);

  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <p className="text-muted-foreground">
          Upload invoices, emails, letters or job postings. {customer.assistant}{" "}
          reads each one and files it, or asks for a review when it isn&apos;t
          sure or an invoice is large.
        </p>
        <FileUpload
          action={uploadDocuments}
          name="documents"
          accept=".pdf,image/png,image/jpeg,image/webp"
          multiple={maxInboxFiles}
          label="Upload documents"
          pending="Uploading…"
          icon={<FileText aria-hidden />}
        />
      </div>
      <InboxRefresh
        running={items
          .filter((item) => running.has(item.status))
          .map((item) => `${item.id}:${item.status}`)
          .sort()
          .join(",")}
      />

      {items.length === 0 ? (
        <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed px-6 py-12 text-center">
          <p className="font-medium">No documents yet</p>
          <p className="text-sm text-muted-foreground">
            Uploaded documents show up here.
          </p>
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Document</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>To check</TableHead>
              <TableHead className="text-right">Updated</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => {
              const status = inboxStatusDisplay[item.status];
              return (
                <TableRow key={item.id} data-status={item.status}>
                  <TableCell className="max-w-64 truncate font-medium">
                    {item.requestId ? (
                      <Link
                        href={`/requests/${item.requestId}`}
                        className="underline-offset-4 hover:underline"
                      >
                        {item.name}
                      </Link>
                    ) : (
                      item.name
                    )}
                  </TableCell>
                  <TableCell>
                    {item.kind ? kindLabels[item.kind] : "—"}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className={status.badgeClass}>
                      {status.label}
                    </Badge>
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {item.status === "awaiting_review" ? (
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <ToCheck item={item} />
                        <Review
                          item={item}
                          email={email}
                          held={held}
                          admins={admins}
                        />
                      </div>
                    ) : (
                      <ToCheck item={item} />
                    )}
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground tabular-nums">
                    <UtcTime iso={item.updatedAt} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      <section aria-labelledby="outbox" className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1">
            <h2 id="outbox" className="text-lg font-semibold">
              Outbox
            </h2>
            <p className="text-sm text-muted-foreground">
              What the workflows and the morning reminders would send.
            </p>
          </div>
          <RemindersButton />
        </div>
        {outbox.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing in the outbox yet.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>To</TableHead>
                <TableHead>Message</TableHead>
                <TableHead className="text-right">Sent</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {outbox.map((note) => (
                <TableRow key={note.id}>
                  <TableCell>{note.recipient}</TableCell>
                  <TableCell className="whitespace-normal">
                    <Link
                      href={note.link}
                      className="underline-offset-4 hover:underline"
                    >
                      {note.message}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground tabular-nums">
                    <UtcTime iso={note.createdAt} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </>
  );
}
