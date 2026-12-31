import "server-only";

import { z } from "zod";

import { query, stripRefused } from "@/lib/db";
import { kinds } from "@/lib/document-model";
import { mediaTypes, type Source } from "@/lib/extract";
import { inboxStatuses, type InboxStatus } from "@/lib/inbox-options";
import { maxUploadBytes } from "@/lib/upload";

// The inbox: documents waiting to be filed by the document-approval workflow
// (src/inngest/document-approval.ts). An item keeps the uploaded file for a time (src/lib/retention.ts), so
// each step reads it from here rather than from the step before, and every
// step writes its outcome to the item.

/** An inbox item, without its file, which `fileOf` reads. */
export const InboxItem = z.object({
  id: z.string(),
  /** The file's name, as it was uploaded. */
  name: z.string(),
  /** The email of the person who uploaded it. */
  uploader: z.string(),
  mediaType: z.enum(mediaTypes),
  status: z.enum(inboxStatuses),
  /** What WorkBot read, once it has: the kind, its record, each field's confidence and the fields to review. */
  kind: z.enum(kinds).nullable(),
  data: z.record(z.string(), z.unknown()).nullable(),
  confidence: z.record(z.string(), z.number()).nullable(),
  review: z.array(z.string()).nullable(),
  /** The request it became, once filed. */
  requestId: z.string().nullable(),
  /** Why it was rejected or failed. */
  error: z.string().nullable(),
  /** When it arrived and when a step last changed it, as ISO strings in UTC. */
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type InboxItem = z.infer<typeof InboxItem>;

const utc = (column: string) =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

// As in src/lib/documents.ts, times are formatted in SQL so they read the
// same from every driver, and both drivers return jsonb already parsed.
const columns = `id, name, uploader, media_type as "mediaType", status, kind,
  data, confidence, review, request_id as "requestId", error,
  ${utc("created_at")} as "createdAt", ${utc("updated_at")} as "updatedAt"`;

const received = z.object({
  name: z
    .string()
    .transform((name) => name.replace(/\0/g, "").trim().slice(0, 200))
    .pipe(z.string().min(1)),
  uploader: z.email(),
  mediaType: z.enum(mediaTypes),
  data: z
    .instanceof(Uint8Array)
    .refine((data) => data.length > 0, "The file is empty.")
    .refine(
      (data) => data.length <= maxUploadBytes,
      "The file is over the upload limit.",
    ),
});

/** Puts an uploaded file in the inbox, as received, and returns the item. Throws if it isn't a file WorkBot reads. */
export async function receive(
  file: z.input<typeof received>,
): Promise<InboxItem> {
  const { name, uploader, mediaType, data } = received.parse(file);
  const [row] = await query(
    `insert into inbox (name, uploader, media_type, file)
     values ($1, $2, $3, $4)
     returning ${columns}`,
    // A Buffer, which both drivers bind as bytea.
    [name, uploader, mediaType, Buffer.from(data)],
  );
  return InboxItem.parse(row);
}

/** The item with this id, or undefined. */
export async function getItem(id: string): Promise<InboxItem | undefined> {
  if (!z.uuid().safeParse(id).success) return undefined;
  const [row] = await query(`select ${columns} from inbox where id = $1`, [id]);
  return row && InboxItem.parse(row);
}

/** The item's file, as a source to read. Throws if there's no such item, or its file was deleted. */
export async function fileOf(id: string): Promise<Source & { kind: "file" }> {
  const [row] = z.uuid().safeParse(id).success
    ? await query(`select media_type, file from inbox where id = $1`, [id])
    : [];
  if (!row) throw new Error(`No inbox item ${id}.`);
  if (!row.file) throw new Error(`The file of inbox item ${id} was deleted.`);
  return {
    kind: "file",
    data: z.instanceof(Uint8Array).parse(row.file),
    mediaType: z.enum(mediaTypes).parse(row.media_type),
  };
}

/** What a step may change on an item. */
export type ItemChange = Partial<
  Pick<
    InboxItem,
    "status" | "kind" | "data" | "confidence" | "review" | "requestId" | "error"
  >
>;

const changeColumns = {
  status: "status",
  kind: "kind",
  data: "data",
  confidence: "confidence",
  review: "review",
  requestId: "request_id",
  error: "error",
} as const satisfies Record<keyof ItemChange, string>;

const jsonColumns = new Set(["data", "confidence", "review"]);

/** Writes a step's outcome to the item and returns it. Throws if there's no such item. */
export async function updateItem(
  id: string,
  change: ItemChange,
): Promise<InboxItem> {
  const sets = ["updated_at = now()"];
  const params: unknown[] = [id];
  for (const [key, column] of Object.entries(changeColumns)) {
    const value = change[key as keyof ItemChange];
    if (value === undefined) continue;
    // Objects go as text and Postgres parses them, as in recordings.ts.
    const json = jsonColumns.has(key) && value !== null;
    params.push(json ? JSON.stringify(stripRefused(value)) : value);
    sets.push(`${column} = $${params.length}${json ? "::text::jsonb" : ""}`);
  }
  const [row] = z.uuid().safeParse(id).success
    ? await query(
        `update inbox set ${sets.join(", ")} where id = $1 returning ${columns}`,
        params,
      )
    : [];
  if (!row) throw new Error(`No inbox item ${id}.`);
  return InboxItem.parse(row);
}

/**
 * The newest items, at most `limit`, and every item waiting for a review,
 * however old, so one can't drop off the page that reviews it. Newest first.
 */
export async function listInbox(limit = 100): Promise<InboxItem[]> {
  const status: InboxStatus = "awaiting_review";
  const rows = await query(
    `select ${columns} from inbox
     where status = $2
        or id in (select id from inbox order by created_at desc, seq desc limit $1)
     order by created_at desc, seq desc`,
    [limit, status],
  );
  return rows.map((row) => InboxItem.parse(row));
}

/** The items that have been waiting for a reviewer since before `cutoff`, oldest first, at most `limit`. */
export async function waitingSince(
  cutoff: Date,
  limit = 100,
): Promise<InboxItem[]> {
  const status: InboxStatus = "awaiting_review";
  const rows = await query(
    `select ${columns} from inbox
     where status = $1 and updated_at < $2
     order by updated_at, seq
     limit $3`,
    [status, cutoff.toISOString(), limit],
  );
  return rows.map((row) => InboxItem.parse(row));
}

/** Deletes these items, files and all: an upload the engine never heard of. */
export async function discard(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await query(`delete from inbox where id = any($1::uuid[])`, [ids]);
}
