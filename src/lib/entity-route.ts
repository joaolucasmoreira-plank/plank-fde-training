import "server-only";

import { connection } from "next/server";

import { currentUser } from "@/lib/auth";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import {
  type Entity,
  type EntityRecord,
  inputSchema,
  maxLengthOf,
} from "@/lib/entity";
import { addRecord, listRecords } from "@/lib/entity-store";
import { invalid, readJson } from "@/lib/json-body";

// The handlers behind every generated API route, one per method. The codes and
// bodies are those of src/app/api/AGENTS.md.

const noStore = { "Cache-Control": "no-store" };

/** The person signed in, if they may use this entity. */
async function allowedUser({ access }: Entity) {
  const user = await currentUser();
  return user && (access === "user" || user.admin) ? user : null;
}

const refused = () =>
  Response.json({ error: "Sign in first" }, { status: 401, headers: noStore });

/** Runs `work`, or answers 503 when the database didn't answer. Any other error is a bug, so it's rethrown. */
async function orUnavailable(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (!databaseUnavailable(error)) throw error;
    console.error(
      "An entity's API couldn't reach the database:",
      reasonOf(error),
    );
    return Response.json(
      { error: "The database didn't answer" },
      { status: 503, headers: noStore },
    );
  }
}

/** Answers GET with the 100 latest records, newest first. */
export async function getRecords(entity: Entity): Promise<Response> {
  // Never prerendered: the list changes with every new record.
  await connection();
  if (!(await allowedUser(entity))) return refused();
  return orUnavailable(async () =>
    Response.json(
      { records: await listRecords(entity) } satisfies {
        records: EntityRecord[];
      },
      { headers: noStore },
    ),
  );
}

/** What the largest valid body needs: an escaped character takes 6 bytes. */
const maxBytes = ({ fields }: Entity) =>
  fields.reduce((sum, field) => sum + 6 * maxLengthOf(field) + 200, 200);

/** Answers POST: saves a record and gives it back. */
export async function postRecord(
  entity: Entity,
  request: Request,
): Promise<Response> {
  const user = await allowedUser(entity);
  if (!user) return refused();
  const json = await readJson(request, maxBytes(entity));
  if (!json.ok) return json.response;
  const parsed = inputSchema(entity).safeParse(json.body);
  if (!parsed.success) return invalid(parsed.error.issues);

  return orUnavailable(async () => {
    const added = await addRecord(entity, parsed.data, user.email);
    if (!added.ok) {
      return Response.json(
        { error: "Too many requests" },
        {
          status: 429,
          headers: { ...noStore, "Retry-After": String(added.retryAfter) },
        },
      );
    }
    return Response.json(
      { record: added.record },
      {
        status: 201,
        headers: noStore,
      },
    );
  });
}
