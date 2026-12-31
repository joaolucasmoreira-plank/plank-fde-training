import "server-only";

import { z } from "zod";

import { query } from "./db.ts";
import { levels, type Level } from "./levels.ts";

// The people who may sign in, each with an access level. Each customer has a
// list of its own (src/lib/schema.ts). It's read on every request, so a change
// applies from the person's next one.

/** An email as the list keeps it. */
export const Email = z
  .string({ error: "Write an email." })
  .trim()
  .toLowerCase()
  .pipe(z.email("Write a valid email.").max(254, "That email is too long."));

export const AccessLevel = z.enum(levels, {
  error: `Choose a level: ${levels.join(", ")}.`,
});

/** Someone to add, as a form or the terminal gives them. */
export const NewPerson = z.object({
  email: Email,
  name: z
    .string({ error: "Write a name." })
    .trim()
    .min(1, "Write a name.")
    .max(100, "Keep the name under 101 characters."),
  level: AccessLevel,
});

/** Someone on the list. */
const Person = z.object({
  email: z.string(),
  name: z.string(),
  level: AccessLevel,
});
export type Person = z.infer<typeof Person>;

/** A change the list refuses. Its message is for the person who asked. */
export class PeopleError extends Error {
  override name = "PeopleError";
}

/** Everyone on the list, by name. */
export async function listPeople(): Promise<Person[]> {
  const rows = await query(
    `select email, name, level from people order by lower(name), email`,
  );
  return rows.map((row) => Person.parse(row));
}

/** The person with this email, or null when they aren't on the list. */
export async function personOf(email: string): Promise<Person | null> {
  const [row] = await query(
    `select email, name, level from people where email = $1`,
    [email],
  );
  return row ? Person.parse(row) : null;
}

/** The emails of every admin. */
export async function adminEmails(): Promise<string[]> {
  const people = await listPeople();
  return people.filter(({ level }) => level === "admin").map((p) => p.email);
}

export async function addPerson({ email, name, level }: Person) {
  const added = await query(
    `insert into people (email, name, level) values ($1, $2, $3)
     on conflict (tenant, email) do nothing returning email`,
    [email, name, level],
  );
  if (added.length === 0) {
    throw new PeopleError(`${email} is already on the list.`);
  }
}

/**
 * Locks every admin's row, so 2 admins who lower or remove each other at the
 * same moment take turns, and the second finds itself the last one.
 */
const lockAdmins = `with admins as materialized (
  select email from people where level = 'admin' order by email for update
)`;

/** The person at $1 isn't an admin, or isn't the only one. */
const notTheLast = `(not exists (select from admins where email = $1)
  or exists (select from admins where email <> $1))`;

async function refuseUnlessDone(done: unknown[], email: string) {
  if (done.length > 0) return;
  throw new PeopleError(
    (await personOf(email))
      ? "The last admin can't be removed or given a lower level. Make someone else an admin first."
      : `${email} isn't on the list.`,
  );
}

export async function changeLevel(email: string, level: Level) {
  const changed = await query(
    `${lockAdmins} update people set level = $2
     where email = $1 and ($2 = 'admin' or ${notTheLast}) returning email`,
    [email, level],
  );
  await refuseUnlessDone(changed, email);
}

/**
 * Takes someone off the list. What they made stays, and the roles they hold,
 * but the keys they issued end (`revoke_issued_keys` in src/lib/schema.ts), as
 * they do for an admin who gets a lower level.
 */
export async function removePerson(email: string) {
  const removed = await query(
    `${lockAdmins} delete from people
     where email = $1 and ${notTheLast} returning email`,
    [email],
  );
  await refuseUnlessDone(removed, email);
}
