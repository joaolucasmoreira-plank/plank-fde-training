import { DocumentRecord } from "./document-model.ts";
import { type Change, cleanContact } from "./rules.ts";

// The contact a document gives: an invoice's vendor, an email's sender or a
// letter's writer. src/lib/db.ts imports this file, so it can't import that
// one, and everything goes by relative path.

type DocumentContact = {
  name: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  /** What the rules changed in it. */
  changes: Change[];
  /** The part of the document about the person, as it was read, and nothing else of it. */
  original: Record<string, string | null>;
};

const addressText = /[^\s<>()[\]",;:]+@[^\s<>()[\]",;:]+/;
/** An address with what holds it, such as `<dana@example.com>` or Outlook's `[mailto:dana@example.com]`. */
const heldAddress = new RegExp(
  `[<([]*(?:mailto:)?\\s*${addressText.source}[>)\\]]*`,
  "i",
);

/** The text on one line and at most 200 characters, or null when it's blank. */
const tidy = (text: string | null) =>
  text
    ?.replace(/\s+/g, " ")
    .trim()
    .slice(0, 200)
    // The cut can leave half an emoji, which Postgres refuses.
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd() || null;

/** The address in a text, in lower case, or null without a valid one of at most 254 characters. */
function emailIn(text: string | null): string | null {
  const found = addressText
    .exec(text ?? "")?.[0]
    .replace(/^'+|['.]+$/g, "")
    .toLowerCase();
  return found && found.length <= 254 && /^[^@]+@[^@]+\.[^@]+$/.test(found)
    ? found
    : null;
}

/** The phone number in a text, never its other words: a model reads contacts, and anyone can write a document. */
const phoneIn = (text: string | null) =>
  /[+(]*\d[\d +().\/–-]{3,36}\d/.exec(tidy(text) ?? "")?.[0] ?? null;

/** The name in "Dana Reyes <dana@example.com>", without the address and the marks around both. */
const nameIn = (from: string | null) =>
  tidy(
    (emailIn(from) ? from!.replace(heldAddress, "") : (from ?? ""))
      .replace(/^[\s"',;:]+|[\s"',;:]+$/g, "")
      .replace(/^\(([^()]*)\)$/, "$1"),
  );

/** The contact a document gives, after the rules, or null for a job posting or a document that names nobody. */
export function contactOf({
  kind,
  data,
}: DocumentRecord): DocumentContact | null {
  if (kind === "job") return null;
  const { email, phone } = data;
  const [who, contact] =
    kind === "invoice"
      ? [
          { vendor: data.vendor },
          { name: null, company: tidy(data.vendor), email: emailIn(email) },
        ]
      : [
          { from: data.from },
          {
            name: nameIn(data.from),
            company: null,
            email: emailIn(email) ?? emailIn(data.from),
          },
        ];
  // A phone alone names nobody.
  if (!contact.name && !contact.company && !contact.email) return null;
  return {
    ...contact,
    ...cleanContact({ ...contact, phone: phoneIn(phone) }),
    original: { kind, ...who, email, phone },
  };
}

/** Whether a rule guessed the company, in SQL. */
const guessed = (row: string) => `${row}.changes @> '[{"field": "company"}]'`;
/** Whether the new document's company is the one to keep: it fills a gap, or replaces a guess. */
const takesCompany = `(excluded.company is not null and (
  contacts.company is null or (${guessed("contacts")} and not ${guessed("excluded")})
))`;

/**
 * SQL that saves a document's contact, given as JSON or null in the parameter
 * `contact`. `document` is a table with the document's row. The email names
 * the contact, so a second document from it fills the gaps, and
 * replaces only a company a rule guessed. Without an email, there's nothing safe to match on: two people can
 * share a name. Then the contact is the document's own.
 */
export const saveContact = (contact: string, document: string) => `
  insert into contacts (id, source, name, company, email, phone, changes, original)
  select 'document#' || coalesce(c.email, d.id::text), 'document',
    c.name, c.company, c.email, c.phone, c.changes,
    c.original || jsonb_build_object('document', d.id)
  from ${document} d, jsonb_to_record(${contact}::text::jsonb) as c (
    name text, company text, email text, phone text, changes jsonb,
    original jsonb
  )
  where ${contact}::text is not null
  on conflict (tenant, id) do update set
    name = coalesce(contacts.name, excluded.name),
    company = case when ${takesCompany} then excluded.company else contacts.company end,
    phone = coalesce(contacts.phone, excluded.phone),
    -- Each value keeps the record of its own change.
    changes = (
      select coalesce(jsonb_agg(change), '[]') from (
        select change from jsonb_array_elements(contacts.changes) as change
        where not (change->>'field' = 'company' and ${takesCompany})
        union all
        select change from jsonb_array_elements(excluded.changes) as change
        where case change->>'field'
          when 'company' then ${takesCompany} else contacts.phone is null end
      ) as kept
    )
  where (contacts.name is null and excluded.name is not null)
    or ${takesCompany}
    or (contacts.phone is null and excluded.phone is not null)`;

/**
 * Saves the contacts of the documents saved before contacts were kept, or of
 * every document with `all`, which throws in the end if one couldn't be saved.
 * A contact that's already there stays as it is.
 */
export async function copyContacts(
  run: (
    text: string,
    params: readonly unknown[],
  ) => Promise<Record<string, unknown>[]>,
  { all = false } = {},
): Promise<void> {
  const rows = await run(
    `select id, kind, data from documents where $1 or not contact_saved
     order by created_at, seq`,
    [all],
  );
  let failed = 0;
  for (const { id, ...row } of rows) {
    const record = DocumentRecord.safeParse(row);
    if (!record.success) console.error(`Document ${id} gave no contact.`);
    const contact = record.success ? contactOf(record.data) : null;
    // One contact that can't be saved mustn't keep the database from opening.
    try {
      await run(
        `with document as (
           select id from documents where id = $2::uuid
         ), done as (
           update documents set contact_saved = true
           where id = $2::uuid and not contact_saved
         ) ${contact ? saveContact("$1", "document") : "select $1::text from document"}`,
        [contact && JSON.stringify(contact), id],
      );
    } catch (error) {
      console.error(`Couldn't save the contact of document ${id}.`, error);
      failed++;
    }
  }
  if (all && failed > 0) {
    throw new Error(`Couldn't save the contacts of ${failed} documents.`);
  }
}
