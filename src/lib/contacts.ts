import "server-only";

import { z } from "zod";

import { likePatterns, query } from "./db.ts";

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
  email: z.string().nullable(),
  phone: z.string().nullable(),
});
export type Contact = z.infer<typeof Contact>;

/**
 * The first 20 contacts, by name, that have every one of the words in their
 * name, company, email or phone, whatever the letter case. No words find
 * nothing.
 */
export async function findContacts(words: string): Promise<Contact[]> {
  const patterns = likePatterns(words);
  if (patterns.length === 0) return [];
  const rows = await query(
    `select id, source, name, company, email, phone from contacts
     where not exists (
       select from jsonb_array_elements_text($1::text::jsonb) as pattern
       where concat_ws(' ', name, company, email, phone) not ilike pattern
     )
     order by coalesce(name, company, email), id limit 20`,
    [JSON.stringify(patterns)],
  );
  return z.array(Contact).parse(rows);
}
