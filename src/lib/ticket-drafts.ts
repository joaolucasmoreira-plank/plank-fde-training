import "server-only";

import { z } from "zod";

import { customer } from "./customer.ts";
import { query } from "./db.ts";
import { type Filing, filingOf, wasTried, type Write } from "./filings.ts";
import { type Confirm, ticketTools } from "./ticket-tools.ts";
import type { Tool } from "./tool.ts";

// The tickets and comments the admin assistant prepared. Its model can only
// save a draft here. A person sends it from the page, by its id, so nothing
// the browser or the model says can change the text they were shown.

/** The 2 tools that write, once per key, as in the terminal chat. */
const tools = (confirm: Confirm, person: string) =>
  ticketTools(confirm, person.toLowerCase());

const gone =
  "This draft is gone: it was cancelled, replaced, or is over a day old. Ask for it again.";

/**
 * The tools that write, for a chat on a page: each saves a draft for `person`
 * where the terminal's would ask them, and GitHub isn't called.
 */
export const draftTools = (person: string): Tool[] =>
  tools(async () => false, person).map((definition) => ({
    ...definition,
    run: async (input, context) => {
      let preview: string | undefined;
      const [prepare] = tools(async (text) => {
        preview = text;
        return false;
      }, person).filter(({ name }) => name === definition.name);
      const answer = await prepare.run(input, context);
      // It asked nothing: a dry run, a key that was used, or no token.
      if (preview === undefined) return answer;
      const draft = await saveDraft(person, definition.name, input, preview);
      return JSON.stringify({
        draft,
        preview,
        note: "Not sent yet. The page now shows the person this text, with Send and Cancel. Only they can send it, and you won't be told if they did, so never say it was sent.",
      });
    },
  }));

/** Saves a draft in place of the person's earlier one with the same key, and drops everyone's old ones. */
async function saveDraft(
  person: string,
  tool: string,
  input: { [field: string]: unknown },
  preview: string,
): Promise<string> {
  const [{ id }] = await query<{ id: string }>(
    // As text first: postgres.js would encode the JSON a second time.
    // The new id is what ends the card of the draft it replaces.
    `with dropped as (
       delete from ticket_drafts
       where created_at < now() - interval '1 day' and not (
         person = $1 and tool = $2 and input->>'key' = $3::text::jsonb->>'key'
       )
     )
     insert into ticket_drafts (person, tool, input, preview)
     values ($1, $2, $3::text::jsonb, $4)
     on conflict (tenant, person, tool, (input->>'key')) do update set
       id = excluded.id, input = excluded.input, preview = excluded.preview,
       created_at = excluded.created_at
     returning id`,
    [person.toLowerCase(), tool, JSON.stringify(input), preview],
  );
  return id;
}

/** The write a draft stands for. */
const writeOf = (source: string, tool: string, key: string): Write => ({
  source,
  kind: tool === "file_ticket" ? "ticket" : "comment",
  key,
});

/** What sending a draft came to: what was filed, now or before, or why not. */
export type Sent = { message: string; filing?: Filing };

/** Sends a draft of `person`'s, exactly as shown. Throws what GitHub or the database said. */
export async function sendDraft(id: string, person: string): Promise<Sent> {
  const [draft] = z.uuid().safeParse(id).success
    ? await query<{
        tool: string;
        input: { key: string };
        preview: string;
      }>(
        `select tool, input, preview from ticket_drafts
         where id = $1 and person = $2
           and created_at > now() - interval '1 day'`,
        [id, person.toLowerCase()],
      )
    : [];
  const source = customer.ticketRepository;
  if (!draft || !source) return { message: gone };
  const { tool: name, input, preview } = draft;
  const [write] = tools(async (text) => {
    // The repository or the signature can change with a deployment.
    if (text !== preview) {
      throw new Error("Nothing was sent: the text changed. Ask for it again.");
    }
    return true;
  }, person).filter((tool) => tool.name === name);

  const answer = await write.run(input, { level: "admin" });
  const filing = await filingOf(writeOf(source, name, input.key));
  return filing
    ? { message: answer.replace(`, ${filing.link}`, "."), filing }
    : { message: answer };
}

/**
 * Deletes a draft of `person`'s, and answers whether an earlier try to send it
 * may have reached GitHub, which this doesn't undo.
 */
export async function cancelDraft(
  id: string,
  person: string,
): Promise<boolean> {
  if (!z.uuid().safeParse(id).success) return false;
  const [draft] = await query<{ tool: string; key: string }>(
    `delete from ticket_drafts where id = $1 and person = $2
     returning tool, input->>'key' as key`,
    [id, person.toLowerCase()],
  );
  const source = customer.ticketRepository;
  if (!draft || !source) return false;
  return wasTried(writeOf(source, draft.tool, draft.key));
}
