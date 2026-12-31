import "server-only";

import { z } from "zod";

import { query } from "./db.ts";

// Prompts that change without a deploy (/admin/prompts): the numbered versions
// of each, and the share of traffic each one gets. A version's text never
// changes once it's saved, so a trace's version always names one text. The
// shares of a prompt's versions always add up to 100. cli/ runs this file in
// Node, so it imports relative paths only.

const versionSchema = z.object({
  version: z.number().int().positive(),
  text: z.string(),
  /** What changed in it, for the people comparing versions. */
  note: z.string(),
  /** The percentage of people who get it. */
  share: z.number().int().min(0).max(100),
  /** When it was added, as an ISO string in UTC. */
  createdAt: z.string(),
});

export type PromptVersion = z.infer<typeof versionSchema>;

/** The prompt one person gets: its text, and its id in traces, such as `workbot/system@2`. */
export type Prompt = { id: string; text: string };

/** A split that can't be saved. Its message is for the person who made it. */
export class InvalidSplitError extends Error {}

/**
 * The prompt's versions, newest first, or only those that get traffic. On the
 * first use, saves `seed` as version 1 with all of it; of several first uses
 * at once, one saves it and the others read it.
 */
async function read(
  name: string,
  seed: string,
  liveOnly: boolean,
): Promise<PromptVersion[]> {
  const select = async () =>
    versionSchema.array().parse(
      await query(
        `select version, text, note, share,
           to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt"
         from prompts
         where name = $1 and (share > 0 or not $2::boolean)
         order by version desc`,
        [name, liveOnly],
      ),
    );

  const saved = await select();
  if (saved.length > 0) return saved;
  await query(
    `insert into prompts (name, version, text, note, share)
     values ($1, 1, $2, 'The prompt from the code', 100)
     on conflict (tenant, name, version) do nothing`,
    [name, seed],
  );
  return select();
}

/** Every version of the prompt, newest first, with `seed` as version 1 on the first use. */
export function versions(name: string, seed: string): Promise<PromptVersion[]> {
  return read(name, seed, false);
}

/**
 * Adds the prompt's next version, with no traffic, and returns its number.
 * Throws for a prompt with no version 1 yet.
 */
export async function addVersion(
  name: string,
  text: string,
  note: string,
): Promise<number> {
  // Two versions added at once take the same number, and the second of them
  // adds nothing: it tries again with the next one.
  for (;;) {
    const [added] = await query<{ version: number }>(
      `insert into prompts (name, version, text, note)
       select $1::text, max(version) + 1, $2::text, $3::text
       from prompts where name = $1::text
       on conflict (tenant, name, version) do nothing
       returning version`,
      [name, text, note],
    );
    if (added) return added.version;
  }
}

/**
 * Saves how the prompt's traffic is split: a whole percentage for every
 * version, adding up to 100. Throws an InvalidSplitError for any other split,
 * or when a version isn't in it, and changes nothing.
 */
export async function setShares(
  name: string,
  shares: Record<number, number>,
): Promise<void> {
  const split = Object.entries(shares)
    .map(([version, share]) => ({ version: Number(version), share }))
    .sort((a, b) => a.version - b.version);
  if (
    split.some(
      ({ share }) => !Number.isInteger(share) || share < 0 || share > 100,
    )
  ) {
    throw new InvalidSplitError(
      "Each share must be a whole number from 0 to 100.",
    );
  }
  const total = split.reduce((sum, { share }) => sum + share, 0);
  if (total !== 100) {
    throw new InvalidSplitError(
      `The shares must add up to 100. These add up to ${total}.`,
    );
  }

  // One statement updates every version or none.
  const updated = await query(
    `update prompts set share = split.share
     from unnest($2::int[], $3::int[]) as split (version, share)
     where prompts.name = $1 and prompts.version = split.version
       and $2::int[] = (
         select array_agg(version order by version) from prompts where name = $1
       )
     returning prompts.version`,
    [
      name,
      split.map(({ version }) => version),
      split.map(({ share }) => share),
    ],
  );
  if (updated.length === 0) {
    throw new InvalidSplitError(
      "The versions have changed since this page loaded. Reload it and try again.",
    );
  }
}

/** The person's place from 0 to 99, always the same one: the FNV-1a hash of its name, modulo 100. */
function bucketOf(person: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(person)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash % 100;
}

/**
 * The version of the prompt this person gets: the same one until the split
 * changes. On the first use, `seed` becomes version 1.
 */
export async function promptOf(
  name: string,
  person: string,
  seed: string,
): Promise<Prompt> {
  const live = (await read(name, seed, true)).reverse();
  const bucket = bucketOf(person);
  let upTo = 0;
  for (const { version, text, share } of live) {
    upTo += share;
    if (bucket < upTo) return { id: `${name}@${version}`, text };
  }
  throw new Error(`The shares of ${name} don't add up to 100`);
}
