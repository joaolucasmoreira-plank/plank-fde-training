import { query } from "./db.ts";
import type { Level } from "./levels.ts";
import { addPerson } from "./people.ts";

/**
 * For tests: runs statements as the embedded database's owner, such as
 * `truncate`, which the app's own role can't, then goes back to that role.
 */
export async function asOwner(...statements: string[]): Promise<void> {
  await query("reset role");
  try {
    for (const statement of statements) await query(statement);
  } finally {
    await query("set role workbot_app");
  }
}

/** For tests: makes these the only people on the list, each with a level. */
export async function setPeople(people: Record<string, Level>): Promise<void> {
  await asOwner("truncate people");
  for (const [email, level] of Object.entries(people)) {
    const name = email[0].toUpperCase() + email.slice(1, email.indexOf("@"));
    await addPerson({ email, name, level });
  }
}
