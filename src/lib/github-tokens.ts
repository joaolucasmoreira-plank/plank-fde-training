import "server-only";

import { z } from "zod";

import { config } from "./config.ts";
import { customer } from "./customer.ts";
import { query, reasonOf } from "./db.ts";
import { withGitHub } from "./github.ts";
import { PeopleError } from "./people.ts";
import { seal, sealingKeyId, unseal } from "./secrets.ts";

// The GitHub tokens admins connect, so the tickets and comments they have
// WorkBot write are filed as them. Sealed in the database, and opened only for
// the call that needs one. A trigger deletes the token of someone who is
// removed or stops being an admin (src/lib/schema.ts). The terminal runs this
// file in Node, so it imports by relative path.

/** A fine-grained token, the only kind that can be limited to one repository. */
export const GitHubToken = z
  .string({ error: "Paste a token." })
  .trim()
  .max(255, "That token is too long.")
  .regex(/^github_pat_\w+$/, {
    error: "Paste a fine-grained token, which starts with github_pat_.",
  });

/** Someone's token as it's shown: never the token itself. */
const Connected = z.object({
  email: z.string(),
  last4: z.string(),
  connectedAt: z.date(),
});
export type Connected = z.infer<typeof Connected>;

/** Every connected token of this customer's admins. */
export async function connectedTokens(): Promise<Connected[]> {
  const rows = await query(
    `select email, last4, connected_at as "connectedAt" from github_tokens`,
  );
  return rows.map((row) => Connected.parse(row));
}

/**
 * Whether GitHub failed because of the token, by its words: it has ended, may
 * not do this, or doesn't reach the repository, which GitHub says isn't found.
 * A ticket that doesn't exist reads the same. A rate limit can be a 403 too.
 */
export function refusesToken(error: unknown): boolean {
  // writeOnce adds the key to GitHub's words, and a key may hold a number.
  const reason = reasonOf((error instanceof Error && error.cause) || error);
  return (
    !/rate limit/i.test(reason) &&
    /unauthorized|forbidden|not accessible|not found|could not resolve to a repository|\b40[134]\b/i.test(
      reason,
    )
  );
}

/** Throws a PeopleError that says why, unless the token reads the ticketing repository. */
async function check(token: string): Promise<void> {
  const repository = customer.ticketRepository;
  if (!repository) throw new PeopleError("No ticketing system is connected.");
  const [owner, repo] = repository.split("/");
  let connected = false;
  try {
    await withGitHub(
      async ({ call }) => {
        connected = true;
        await call("list_issues", { owner, repo, perPage: 1 });
      },
      { token },
    );
  } catch (error) {
    const why = !refusesToken(error)
      ? "GitHub couldn't check this token. Try again."
      : connected
        ? `This token can't read the tickets in ${repository}.`
        : "GitHub refused this token. Check that you copied all of it, and that it hasn't expired.";
    // GitHub has no reason to repeat the token, but this is shown.
    const reason = reasonOf(error).replaceAll(token, "[token]");
    throw new PeopleError(`${why} The reason: ${reason}`);
  }
}

/** Saves an admin's token in place of the one they had, once GitHub accepts it. */
export async function connectToken(email: string, token: string) {
  if (!config.secretsKey) {
    throw new PeopleError(
      "Tokens can't be saved here until SECRETS_KEY is set.",
    );
  }
  await check(token);
  const { sealed, keyId } = seal(token, email);
  // Locks the admin's row, so they can't be removed while this is saved.
  const saved = await query(
    `with admin as materialized (
       select email from people where email = $1 and level = 'admin' for share
     )
     insert into github_tokens (email, sealed, key_id, last4)
     select email, $2, $3, $4 from admin
     on conflict (tenant, email) do update set sealed = excluded.sealed,
       key_id = excluded.key_id, last4 = excluded.last4, connected_at = now()
     returning email`,
    [email, sealed, keyId, token.slice(-4)],
  );
  if (saved.length === 0) throw new PeopleError(`${email} isn't an admin.`);
}

/** Deletes someone's token, and says whether they had one. */
export async function disconnectToken(email: string): Promise<boolean> {
  const deleted = await query(
    `delete from github_tokens where email = $1 returning email`,
    [email],
  );
  return deleted.length > 0;
}

/**
 * The token to write with for this person, or undefined when they connected
 * none. Throws when theirs can't be opened, so nobody files as the app instead.
 */
export async function tokenOf(email: string): Promise<string | undefined> {
  const [row] = await query<{ sealed: string; keyId: string }>(
    `select sealed, key_id as "keyId" from github_tokens where email = $1`,
    [email],
  );
  if (!row) return undefined;
  const token = unseal(row, email);
  if (token === null) {
    throw new Error(
      `The GitHub token ${email} connected can't be opened with this program's SECRETS_KEY. Nothing was sent. ${reconnect(email)}`,
    );
  }
  return token;
}

/** How someone connects their token again. */
export const reconnect = (email: string) =>
  `Connect it again at /settings, or with pnpm users connect ${email}.`;

/** Seals again, with SECRETS_KEY, each token an earlier key sealed. */
export async function resealTokens(): Promise<{
  resealed: number;
  /** Whose tokens no key here opens. */
  stuck: string[];
}> {
  const current = sealingKeyId();
  if (!current) throw new Error("Set SECRETS_KEY to the new key first.");
  const rows = await query<{ email: string; sealed: string; keyId: string }>(
    `select email, sealed, key_id as "keyId" from github_tokens
     where key_id <> $1 order by email`,
    [current],
  );
  let resealed = 0;
  const stuck: string[] = [];
  for (const { email, ...old } of rows) {
    const token = unseal(old, email);
    if (token === null) {
      stuck.push(email);
      continue;
    }
    const { sealed, keyId } = seal(token, email);
    // Not if they replaced or disconnected it meanwhile.
    const changed = await query(
      `update github_tokens set sealed = $2, key_id = $3
       where email = $1 and sealed = $4 returning email`,
      [email, sealed, keyId, old.sealed],
    );
    resealed += changed.length;
  }
  return { resealed, stuck };
}
