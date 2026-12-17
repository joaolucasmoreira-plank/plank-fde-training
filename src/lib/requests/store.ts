import "server-only";

import { z } from "zod";

import { query } from "@/lib/db";

import {
  requestInputSchema,
  workRequestSchema,
  type Status,
  type WorkRequest,
} from "./model";

// Every query selects these, so each row has the shape of a WorkRequest.
// The time is formatted in SQL as an ISO string in UTC, as
// Date.prototype.toISOString writes it, so it reads the same from every driver.
export const columns = `id, title, details, team, priority, status,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt"`;

function toRequest(row: unknown): WorkRequest {
  return workRequestSchema.parse(row);
}

/** An id that can't match a uuid column, so it's never sent to the database. */
function isId(id: string): boolean {
  return z.uuid().safeParse(id).success;
}

/** Validates the input and saves a new open request. Throws a ZodError if the input is invalid. */
export async function createRequest(input: unknown): Promise<WorkRequest> {
  const { title, details, team, priority } = requestInputSchema.parse(input);
  const [row] = await query(
    `insert into requests (title, details, team, priority)
     values ($1, $2, $3, $4)
     returning ${columns}`,
    [title, details, team, priority],
  );
  return toRequest(row);
}

/** The request with this id, or undefined if there is none. */
export async function getRequest(id: string): Promise<WorkRequest | undefined> {
  if (!isId(id)) return undefined;
  const [row] = await query(`select ${columns} from requests where id = $1`, [
    id,
  ]);
  return row && toRequest(row);
}

/**
 * Sets the status of the request with this id and returns it, or undefined
 * if there is none.
 */
export async function updateRequestStatus(
  id: string,
  status: Status,
): Promise<WorkRequest | undefined> {
  if (!isId(id)) return undefined;
  const [row] = await query(
    `update requests set status = $2 where id = $1 returning ${columns}`,
    [id, status],
  );
  return row && toRequest(row);
}

/**
 * Validates the input and replaces the title, details, team and priority of
 * the request with this id, keeping its id, status and creation time.
 * Returns it, or undefined if there is none. Throws a ZodError if the input
 * is invalid.
 */
export async function updateRequest(
  id: string,
  input: unknown,
): Promise<WorkRequest | undefined> {
  const { title, details, team, priority } = requestInputSchema.parse(input);
  if (!isId(id)) return undefined;
  const [row] = await query(
    `update requests
     set title = $2, details = $3, team = $4, priority = $5
     where id = $1
     returning ${columns}`,
    [id, title, details, team, priority],
  );
  return row && toRequest(row);
}

/** Every request, newest first. */
export async function listRequests(): Promise<WorkRequest[]> {
  const rows = await query(
    `select ${columns} from requests
     order by created_at desc, seq desc`,
  );
  return rows.map(toRequest);
}

/** The open requests created before `cutoff`, oldest first, at most `limit`. */
export async function openSince(
  cutoff: Date,
  limit = 100,
): Promise<WorkRequest[]> {
  const status: Status = "open";
  const rows = await query(
    `select ${columns} from requests
     where status = $1 and created_at < $2
     order by created_at, seq
     limit $3`,
    [status, cutoff.toISOString(), limit],
  );
  return rows.map(toRequest);
}

/**
 * Deletes the request with this id for good and returns it as it was, or
 * undefined if there is none.
 */
export async function deleteRequest(
  id: string,
): Promise<WorkRequest | undefined> {
  if (!isId(id)) return undefined;
  const [row] = await query(
    `delete from requests where id = $1 returning ${columns}`,
    [id],
  );
  return row && toRequest(row);
}
