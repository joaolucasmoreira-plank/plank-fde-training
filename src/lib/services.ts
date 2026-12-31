import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import { query } from "./db.ts";
import type { Level } from "./levels.ts";
import { AccessLevel, PeopleError } from "./people.ts";

// The programs that may call the API (src/lib/api-user.ts), each with an
// access level and its own keys. Each customer has its own. A key is shown
// once, when it's made: the database holds only its hash.

/** A service's name. Never an email, so it can't be mistaken for a person. */
export const ServiceName = z
  .string({ error: "Write a name." })
  .trim()
  .min(1, "Write a name.")
  .max(60, "Keep the name under 61 characters.")
  .regex(
    /^[\p{L}\p{N} ._-]*$/u,
    "Use only letters, numbers, spaces, dots, dashes and underscores in the name.",
  );

/** How long a key lasts, as a form or the terminal gives it: days, or null for never. */
export const KeyDays = z
  .string()
  .regex(/^(never|0*([1-9]\d?|[12]\d\d|3[0-5]\d|36[0-5]))$/, {
    error: "Choose from 1 to 365 days, or never.",
  })
  .transform((days) => (days === "never" ? null : Number(days)));

export const defaultKeyDays = "7";

export const NewService = z.object({ name: ServiceName, level: AccessLevel });

/** A key as it's listed, never the key itself. */
const ServiceKey = z.object({
  id: z.uuid(),
  last4: z.string(),
  issuedBy: z.string(),
  expiresAt: z.date().nullable(),
  expired: z.boolean(),
  lastUsedAt: z.date().nullable(),
  revokedAt: z.date().nullable(),
});
export type ServiceKey = z.infer<typeof ServiceKey>;

export type Service = { name: string; level: Level; keys: ServiceKey[] };

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

/** 32 random bytes, too many to guess, so a plain hash is enough to keep. */
const newKey = () => `wb_${randomBytes(32).toString("base64url")}`;

/** Every service, by name, each with its keys, the newest first. */
export async function listServices(): Promise<Service[]> {
  const rows = await query(
    `select services.name, level, service_keys.id, last4,
       issued_by as "issuedBy", expires_at as "expiresAt",
       coalesce(expires_at <= now(), false) as expired,
       last_used_at as "lastUsedAt", revoked_at as "revokedAt"
     from services left join service_keys on service = services.id
     order by name_key, issued_at desc, service_keys.id`,
  );
  const services = new Map<string, Service>();
  for (const row of rows) {
    const { name, level } = NewService.parse(row);
    const service = services.get(name) ?? { name, level, keys: [] };
    services.set(name, service);
    if (row.id) service.keys.push(ServiceKey.parse(row));
  }
  return [...services.values()];
}

/** Who issued a key made with `pnpm users`, which has no signed-in person. */
export const terminal = "terminal";

/**
 * Locks the row of the admin at $3, so they can't be removed while they issue
 * a key: it's either ended with the others or never made.
 */
const lockIssuer = `with issuer as materialized (
  select email from people where email = $3 and level = 'admin' for share
)`;
const mayIssue = `($3 = '${terminal}' or exists (select from issuer))`;

/** The columns of a new key, from $1 to $4, for a service's id. */
const insertKey = `insert into service_keys (service, hash, last4, issued_by, expires_at)
  select id, $1, $2, $3, now() + make_interval(days => $4::integer) from`;

const keyValues = (key: string, issuedBy: string, days: number | null) => [
  hashOf(key),
  key.slice(-4),
  issuedBy,
  days,
];

/** Adds a service with its first key, and gives the key, which nothing can show again. */
export async function addService(
  { name, level }: z.infer<typeof NewService>,
  days: number | null,
  issuedBy: string,
): Promise<string> {
  const key = newKey();
  const added = await query(
    `${lockIssuer}, added as (
       insert into services (name, level) select $5, $6 where ${mayIssue}
       on conflict (tenant, name_key) do nothing returning id
     )
     ${insertKey} added returning id`,
    [...keyValues(key, issuedBy, days), name, level],
  );
  if (added.length === 0) {
    throw new PeopleError(`There is already a service called ${name}.`);
  }
  return key;
}

const refuseUnless = (done: unknown[], name: string) => {
  if (done.length === 0) {
    throw new PeopleError(`There is no service called ${name}.`);
  }
};

/** Gives a service one more key, beside those it has. */
export async function issueKey(
  name: string,
  days: number | null,
  issuedBy: string,
): Promise<string> {
  const key = newKey();
  const issued = await query(
    `${lockIssuer} ${insertKey} services
     where name_key = lower($5) and ${mayIssue} returning id`,
    [...keyValues(key, issuedBy, days), name],
  );
  refuseUnless(issued, name);
  return key;
}

/** Ends a key at once. It stays listed, with when it was revoked. */
export async function revokeKey(id: string): Promise<void> {
  await query(
    `update service_keys set revoked_at = now()
     where id = $1 and revoked_at is null`,
    [id],
  );
}

export async function changeServiceLevel(name: string, level: Level) {
  refuseUnless(
    await query(
      `update services set level = $2 where name_key = lower($1) returning id`,
      [name, level],
    ),
    name,
  );
}

/** Removes a service and its keys. The requests it filed stay. */
export async function removeService(name: string) {
  refuseUnless(
    await query(
      `delete from services where name_key = lower($1) returning id`,
      [name],
    ),
    name,
  );
}

/**
 * The service that a key belongs to, or why the key is refused. Notes when it
 * was used, at most once a minute, so a busy service doesn't write each time.
 */
export async function serviceOf(
  key: string,
): Promise<{ name: string; level: Level } | "unknown" | "expired"> {
  const [row] = await query(
    `with used as (
       update service_keys set last_used_at = now()
       where hash = $1 and revoked_at is null
         and (expires_at is null or expires_at > now())
         and (last_used_at is null or last_used_at < now() - interval '1 minute')
     )
     select name, level, coalesce(expires_at <= now(), false) as expired
     from service_keys join services on services.id = service
     where hash = $1 and revoked_at is null`,
    [hashOf(key)],
  );
  if (!row) return "unknown";
  return row.expired ? "expired" : NewService.parse(row);
}
