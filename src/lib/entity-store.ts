import "server-only";

import { query } from "@/lib/db";
import {
  columnOf,
  type Entity,
  type EntityRecord,
  inputSchema,
  tableOf,
} from "@/lib/entity";
import {
  entityLimit,
  type RateLimitResult,
  takeRateLimit,
} from "@/lib/rate-limit";

// Saves and lists the records of the entities in content/entities. Their names
// go into the SQL as they are: the description's schema takes only letters,
// digits and hyphens.

const columns = ({ fields }: Entity) =>
  [
    `id`,
    `to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt"`,
    ...fields.map((field) => `"${columnOf(field)}" as "${field.name}"`),
  ].join(", ");

/** Validates the input and saves a new record. Throws a ZodError if the input is invalid. */
export async function createRecord(
  entity: Entity,
  input: unknown,
): Promise<EntityRecord> {
  const values = inputSchema(entity).parse(input);
  const { fields } = entity;
  const [row] = await query<EntityRecord>(
    `insert into "${tableOf(entity)}" (${fields.map((field) => `"${columnOf(field)}"`).join(", ")})
     values (${fields.map((_, index) => `$${index + 1}`).join(", ")})
     returning ${columns(entity)}`,
    fields.map(({ name }) => values[name] ?? null),
  );
  return row;
}

/** Counts a new record against the person's limit, then saves it, unless they're over it. */
export async function addRecord(
  entity: Entity,
  input: unknown,
  email: string,
): Promise<
  | { ok: true; record: EntityRecord }
  | { ok: false; retryAfter: RateLimitResult["retryAfter"] }
> {
  const { allowed, retryAfter } = await takeRateLimit(entityLimit, email);
  if (!allowed) return { ok: false, retryAfter };
  return { ok: true, record: await createRecord(entity, input) };
}

/** The 100 latest records, newest first. */
export async function listRecords(entity: Entity): Promise<EntityRecord[]> {
  return query<EntityRecord>(
    `select ${columns(entity)} from "${tableOf(entity)}"
     order by created_at desc, seq desc limit 100`,
  );
}
