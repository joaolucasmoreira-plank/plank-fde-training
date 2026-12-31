import { query } from "./db.ts";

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
