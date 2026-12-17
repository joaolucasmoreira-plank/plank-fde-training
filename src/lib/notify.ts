import "server-only";

import { z } from "zod";

import { query } from "@/lib/db";

// The notifications outbox: the messages a mail or chat integration would
// send. Nothing sends them yet; they're kept, so they can be read.

export const Notification = z.object({
  id: z.string(),
  /** The email of the person it's for. */
  recipient: z.string(),
  message: z.string(),
  /** A path in the app, such as /requests/<id>. */
  link: z.string(),
  /** When it was written, as an ISO string in UTC. */
  createdAt: z.string(),
});
export type Notification = z.infer<typeof Notification>;

const columns = `id, recipient, message, link,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt"`;

const input = z.object({
  recipient: z.email(),
  message: z
    .string()
    .transform((message) => message.replace(/\0/g, "").trim())
    .pipe(z.string().min(1).max(1000)),
  // A path in the app, never another site.
  link: z.string().regex(/^\/(?!\/)\S*$/, "A link is a path in the app."),
  key: z.string().min(1).max(200).optional(),
});

/**
 * Writes a message for `recipient` to the outbox and returns it. With a `key`,
 * a message already written under it is returned instead, so a retried step
 * doesn't send it twice. Throws on a bad recipient, message, link or key.
 */
export async function notify(
  recipient: string,
  message: string,
  link: string,
  key?: string,
): Promise<Notification> {
  const parsed = input.parse({ recipient, message, link, key });
  const [row] = await query(
    `with written as (
       insert into notifications (recipient, message, link, key)
       values ($1, $2, $3, $4)
       on conflict (key) do nothing
       returning ${columns}
     )
     select * from written
     union all
     select ${columns} from notifications
     where key = $4 and not exists (select from written)`,
    [parsed.recipient, parsed.message, parsed.link, parsed.key ?? null],
  );
  return Notification.parse(row);
}

/** The outbox, oldest first: every message, or only those for `recipient`. */
export async function listNotifications(
  recipient?: string,
): Promise<Notification[]> {
  const rows =
    recipient === undefined
      ? await query(
          `select ${columns} from notifications order by created_at, seq`,
        )
      : await query(
          `select ${columns} from notifications
           where recipient = $1 order by created_at, seq`,
          [recipient],
        );
  return rows.map((row) => Notification.parse(row));
}
