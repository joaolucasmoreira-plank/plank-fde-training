import "server-only";

import { connection } from "next/server";
import { z } from "zod";

import { customer } from "@/lib/customer";
import { query } from "@/lib/db";
import {
  Email,
  Invoice,
  JobPosting,
  Letter,
  schemas,
  type Kind,
} from "@/lib/document-model";
import {
  classify,
  type DocumentModels,
  fittingKind,
  content,
  extract,
  type Source,
} from "@/lib/extract";
import type { Usage } from "@/lib/models";
import {
  requestInputSchema,
  workRequestSchema,
  type Priority,
  type Team,
  type WorkRequest,
} from "@/lib/requests/model";
import { columns as requestColumns } from "@/lib/requests/store";
import type { WebOptions } from "@/lib/web";

// Documents filed as requests: WorkBot tells a document's kind, reads it into
// that kind's record (src/lib/document-model.ts), files a request from the
// record and keeps the record with it. The file itself is never kept.

/** A record WorkBot read, with its kind, so the kind always names its schema. */
export const DocumentRecord = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invoice"), data: Invoice }),
  z.object({ kind: z.literal("email"), data: Email }),
  z.object({ kind: z.literal("letter"), data: Letter }),
  z.object({ kind: z.literal("job"), data: JobPosting }),
]);
export type DocumentRecord = z.infer<typeof DocumentRecord>;

const saved = z.object({
  id: z.string(),
  requestId: z.string(),
  /** The file's name, as it was uploaded, or what the document was read from. */
  name: z.string(),
  /** Each top-level field's confidence, from 0 to 1. */
  confidence: z.record(z.string(), z.number()),
  /** The fields to check: those the model was least sure of. */
  review: z.array(z.string()),
  /** When WorkBot read it, as an ISO string in UTC. */
  createdAt: z.string(),
});

/** A document a request was filed from, as the request's page shows it. */
export const StoredDocument = z.intersection(saved, DocumentRecord);
export type StoredDocument = z.infer<typeof StoredDocument>;

/** The most characters of a document's name that are kept. */
const maxNameChars = 200;

/** The request's title and details limits, from requestInputSchema. */
const maxTitleChars = 120;
const maxDetailsChars = 2000;

/** Text without null characters, which Postgres can't store, trimmed and cut to `max` with an ellipsis. */
function clip(text: string, max: number): string {
  const clean = text.replace(/\0/g, "").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** An amount as 1,551.35. */
function money(amount: number): string {
  return amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** A sentence with its own full stop, never two. */
function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** One bullet per item. */
function bullets(items: readonly string[]): string {
  return items.map((item) => `- ${item}`).join("\n");
}

/** The title and details a record files, before they're cut to fit. */
function describe(record: DocumentRecord): {
  title: string;
  details: string[];
  team: Team;
  priority: Priority;
} {
  switch (record.kind) {
    case "invoice": {
      const { vendor, number, currency, total, dueDate, terms, lines } =
        record.data;
      const amount =
        total === null
          ? ""
          : `, ${[currency, money(total)].filter(Boolean).join(" ")}`;
      const when = [
        dueDate && `Due ${dueDate}.`,
        terms && `Terms: ${sentence(terms)}`,
      ];
      // A receipt is an invoice already paid: only a due date or terms ask
      // for payment.
      const verb = dueDate || terms ? "Pay" : "Record";
      return {
        title: `${verb} ${[vendor, "invoice", number].filter(Boolean).join(" ")}${amount}`,
        details: [
          when.filter(Boolean).join(" "),
          bullets(
            lines.map(({ description, quantity, unitPrice, amount }) =>
              [
                description ?? "Item",
                quantity !== null &&
                  `, ${quantity}${unitPrice === null ? "" : ` at ${money(unitPrice)}`}`,
                amount !== null && `: ${money(amount)}`,
              ]
                .filter(Boolean)
                .join(""),
            ),
          ),
        ],
        team: customer.filing.invoice,
        priority: "normal",
      };
    }
    case "email": {
      const { from, subject, intent, actions, urgency } = record.data;
      return {
        title: subject ?? (from ? `Email from ${from}` : "Email"),
        details: [
          `${intent[0].toUpperCase()}${intent.slice(1)} from ${from ?? "an unknown sender"}.`,
          bullets(actions),
        ],
        team:
          intent === "complaint"
            ? customer.filing.complaintEmail
            : intent === "question"
              ? customer.filing.questionEmail
              : customer.filing.otherEmail,
        priority: urgency,
      };
    }
    case "letter": {
      const { from, subject, summary, requested } = record.data;
      return {
        title: subject ?? (from ? `Letter from ${from}` : "Letter"),
        details: [summary, bullets(requested)],
        team: customer.filing.letter,
        priority: "normal",
      };
    }
    case "job": {
      const { title, company, location, workplace, salary, requirements } =
        record.data;
      const pay =
        salary &&
        [salary.min, salary.max].some((figure) => figure !== null) &&
        `Pay: ${[...new Set([salary.min, salary.max])]
          .filter((figure) => figure !== null)
          .map(money)
          .join(
            " to ",
          )}${salary.currency ? ` ${salary.currency}` : ""}${salary.period ? ` a ${salary.period}` : ""}.`;
      return {
        title: `Job posting: ${title ?? "untitled role"}${company ? ` at ${company}` : ""}`,
        details: [
          [
            location && sentence(location),
            workplace && `Workplace: ${workplace}.`,
            pay,
          ]
            .filter(Boolean)
            .join(" "),
          bullets(requirements),
        ],
        team: customer.filing.job,
        priority: "normal",
      };
    }
  }
}

const articles: Record<Kind, string> = {
  invoice: "an invoice",
  email: "an email",
  letter: "a letter",
  job: "a job posting",
};

/**
 * The request a document files, for the team `filing` in
 * content/customer.json gives its kind, with an email's urgency as the
 * priority and normal otherwise. The title and details are cut to fit the
 * request's limits, and are never empty.
 */
export function toRequest(record: DocumentRecord): {
  title: string;
  details: string;
  team: Team;
  priority: Priority;
} {
  const { title, details, team, priority } = describe(record);
  return {
    title: clip(title, maxTitleChars) || `Filed from ${articles[record.kind]}`,
    details:
      clip(
        details.filter((part) => part.trim()).join("\n\n"),
        maxDetailsChars,
      ) || `Filed from ${articles[record.kind]} WorkBot read.`,
    team,
    priority,
  };
}

// As in src/lib/recordings.ts, the time is formatted in SQL so it reads the
// same from every driver. Both drivers return jsonb already parsed.
const columns = `id, request_id as "requestId", kind, name, data, confidence, review,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt"`;

/** What ingest filed: the request, and the document it was read from. */
export type Ingested = { request: WorkRequest; document: StoredDocument };

/** A NUL, or half of a surrogate pair: Postgres refuses both in `jsonb` and `text`. */
const refused =
  /\0|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * The value with the characters Postgres refuses removed from every string,
 * and every key, in it. Nothing else changes, so a record that doesn't fit
 * its schema still fails.
 */
export function stripRefused<T>(value: T): T {
  if (typeof value === "string") return value.replace(refused, "") as T;
  if (Array.isArray(value)) return value.map(stripRefused) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key.replace(refused, ""),
        stripRefused(item),
      ]),
    ) as T;
  }
  return value;
}

/** Whether Postgres refused a second document for the same inbox item. */
function isItemConflict(error: unknown): boolean {
  const { code, constraint, constraint_name } = (error ?? {}) as Record<
    string,
    unknown
  >;
  return (
    code === "23505" &&
    (constraint ?? constraint_name) === "documents_item_id_idx"
  );
}

/**
 * Files the request and saves the document read for it, in one statement,
 * so both are saved or neither is. Given an inbox item's id, the same
 * statement records the request on the item, so a retried step finds it
 * filed. Throws if either doesn't fit its schema. When the item already has
 * a document, the unique index refuses the statement, request included, and
 * the first request and document come back with `created` false.
 */
export async function saveDocument(
  input: unknown,
  document: DocumentRecord &
    Pick<StoredDocument, "name" | "confidence" | "review">,
  { itemId = null }: { itemId?: string | null } = {},
): Promise<Ingested & { created: boolean }> {
  const { title, details, team, priority } = requestInputSchema.parse(
    stripRefused(input),
  );
  const { kind, data } = stripRefused(DocumentRecord.parse(document));
  // The objects go as text and Postgres parses them, as in recordings.ts.
  let row;
  try {
    [row] = await query(
      `with request as (
       insert into requests (title, details, team, priority)
       values ($1, $2, $3, $4)
       returning *
     ), document as (
       insert into documents (request_id, kind, name, data, confidence, review, item_id)
       select id, $5, $6, $7::text::jsonb, $8::text::jsonb, $9::text::jsonb, $10::uuid
       from request
       returning *
     ), item as (
       update inbox set request_id = (select id from request), updated_at = now()
       where id = $10::uuid
     )
     select
       (select row_to_json(r) from (select ${requestColumns} from request) r) as request,
       (select row_to_json(d) from (select ${columns} from document) d) as document`,
      [
        title,
        details,
        team,
        priority,
        kind,
        clip(stripRefused(document.name), maxNameChars) || "Document",
        JSON.stringify(data),
        JSON.stringify(stripRefused(document.confidence)),
        JSON.stringify(stripRefused(document.review)),
        itemId,
      ],
    );
  } catch (error) {
    if (!itemId || !isItemConflict(error)) throw error;
    // Another attempt filed this item first: return its request and document.
    const [first] = await query(
      `select
         (select row_to_json(r) from (select ${requestColumns} from requests
           where id = d.request_id) r) as request,
         (select row_to_json(x) from (select ${columns} from documents
           where id = d.id) x) as document
       from documents d where d.item_id = $1::uuid`,
      [itemId],
    );
    if (!first) throw error;
    return {
      request: workRequestSchema.parse(first.request),
      document: StoredDocument.parse(first.document),
      created: false,
    };
  }
  return {
    request: workRequestSchema.parse(row.request),
    document: StoredDocument.parse(row.document),
    created: true,
  };
}

/**
 * The documents the request was filed from, oldest first. Waits for a
 * request first, so a page never captures them at build time.
 */
export async function listDocuments(
  requestId: string,
): Promise<StoredDocument[]> {
  await connection();
  if (!z.uuid().safeParse(requestId).success) return [];
  const rows = await query(
    `select ${columns} from documents
     where request_id = $1
     order by created_at, seq`,
    [requestId],
  );
  return rows.map((row) => StoredDocument.parse(row));
}

/** Thrown by ingest when the page at a URL can't be read, before any model runs. */
export class UnreadablePageError extends Error {
  name = "UnreadablePageError";
}

/**
 * Files a request from a document: tells its kind, reads it into that kind's
 * record, files the request `toRequest` gives and saves the record with it.
 * A page is fetched once, as text, so both calls read the same document,
 * and one that can't be read throws UnreadablePageError. A document of
 * none of the kinds throws UnfitDocumentError, and one the model can't read
 * throws BadAnswerError, both before anything is filed, and the request and its
 * document are saved together or not at all.
 */
export async function ingest(
  source: Source,
  name: string,
  models: DocumentModels,
  { web, spent }: { web?: WebOptions; spent?: Usage[] } = {},
): Promise<Ingested> {
  let document = source;
  if (source.kind === "url") {
    let page;
    try {
      [page] = await content(source, web);
    } catch (error) {
      throw new UnreadablePageError(
        error instanceof Error ? error.message : String(error),
      );
    }
    if (page.type === "text") document = { kind: "text", text: page.text };
  }
  // A document of no kind, or too little like one, stops here, after one
  // call and before anything is read or saved.
  const kind = fittingKind(
    await classify(document, models.triage, { web, spent }),
  );
  const read = await extract(document, schemas[kind], models.extract, {
    web,
    spent,
  });
  const record = DocumentRecord.parse({ kind, data: read.data });

  return saveDocument(toRequest(record), {
    ...record,
    name,
    confidence: read.confidence,
    review: read.review,
  });
}
