import "server-only";

import { z } from "zod";

import { likePatterns, query } from "./db.ts";
import { kinds } from "./document-model.ts";

// The people and companies WorkBot meets, in the `contacts` table: those on
// GitHub's tickets (src/lib/tickets.ts) and those documents name
// (src/lib/document-contacts.ts). The terminal chat runs this file in Node, so
// it imports by relative path.

const Contact = z.object({
  /** `github#<login>`, or `document#` and the email, or the document's id without one. */
  id: z.string(),
  source: z.enum(["github", "document"]),
  name: z.string().nullable(),
  company: z.string().nullable(),
  /** Whether a rule guessed the company, from the email's domain. */
  companyGuessed: z.boolean(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
});
export type Contact = z.infer<typeof Contact>;

const columns = `id, source, name, company, email, phone,
  changes @> '[{"field": "company"}]' as "companyGuessed"`;

/**
 * A phone typed in a search, with what people put between its digits. The
 * digits in an email aren't one.
 */
const typedPhone =
  /(?<![\p{L}\d]|@\S*)[+(]*\d[\d\s().\/–-]{5,}\d(?![\p{L}\d]|\S*@)/u;

/**
 * The first 20 contacts, by name, that have every one of the words in their
 * name, company, email or phone, whatever the letter case. A phone matches by
 * its digits, however it's typed. No words find nothing.
 */
export async function findContacts(words: string): Promise<Contact[]> {
  const typed = typedPhone.exec(words)?.[0] ?? "";
  // Without the 0 that some write, as in +44 (0)20, here and in what is saved.
  const digits = typed.replace("(0)", "").replace(/\D/g, "");
  // Fewer digits are searched as a word: too many phones would have them.
  const phone = digits.length >= 7 ? typed : null;
  const others = phone
    ? words
        .replace(typedPhone, " ")
        // What is left of the marks around it, such as a closing bracket.
        .replace(/(?<!\S)[^\p{L}\p{N}\s]+(?!\S)/gu, " ")
    : words;
  const patterns = likePatterns(others);
  if (patterns.length === 0 && !phone) return [];
  const rows = await query(
    `select ${columns} from contacts
     where not exists (
       select from jsonb_array_elements_text($1::text::jsonb) as pattern
       where concat_ws(' ', name, company, email, phone) not ilike pattern
     )
     and (
       $2::text is null
       or regexp_replace(replace(phone, '(0)', ''), '\\D', '', 'g') like '%' || $3::text || '%'
       -- A company's name can hold a number too.
       or concat_ws(' ', name, company, email, phone) like '%' || $2::text || '%'
     )
     order by coalesce(name, company, email), id limit 20`,
    [JSON.stringify(patterns), phone, digits],
  );
  return z.array(Contact).parse(rows);
}

const ListedContact = Contact.extend({
  /** Where WorkBot first met them: on GitHub, or in a kind of document. */
  seen: z.enum(["github", ...kinds]),
});

/** The first 100 contacts, by name. */
export async function listContacts(): Promise<z.infer<typeof ListedContact>[]> {
  const rows = await query(
    `select ${columns},
       case source when 'github' then source else original->>'kind' end as seen
     from contacts
     order by lower(coalesce(name, company, email)), id limit 100`,
  );
  return z.array(ListedContact).parse(rows);
}
