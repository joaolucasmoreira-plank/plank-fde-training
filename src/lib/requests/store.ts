import "server-only";

import { requestInputSchema, type Request, type Status } from "./schema";

/** Oldest requests are dropped past this many, so memory stays bounded. */
export const MAX_REQUESTS = 500;

// Kept on globalThis so the list survives module reloads in `pnpm dev`.
// It lives in server memory: it empties on restart, and each server
// instance keeps its own list.
const store = globalThis as typeof globalThis & {
  workbotRequests?: Request[];
};

function requests(): Request[] {
  store.workbotRequests ??= [];
  return store.workbotRequests;
}

/** Validates the input and saves a new open request. Throws a ZodError if the input is invalid. */
export function createRequest(input: unknown): Request {
  const request: Request = {
    ...requestInputSchema.parse(input),
    id: crypto.randomUUID(),
    status: "open",
    createdAt: new Date().toISOString(),
  };
  const list = requests();
  list.push(request);
  if (list.length > MAX_REQUESTS) list.splice(0, list.length - MAX_REQUESTS);
  return { ...request };
}

/** A copy of the request with this id, or undefined if there is none. */
export function getRequest(id: string): Request | undefined {
  const request = requests().find((candidate) => candidate.id === id);
  return request && { ...request };
}

/**
 * Sets the status of the request with this id and returns a copy of it,
 * or undefined if there is none.
 */
export function updateRequestStatus(
  id: string,
  status: Status,
): Request | undefined {
  const request = requests().find((candidate) => candidate.id === id);
  if (!request) return undefined;
  request.status = status;
  return { ...request };
}

/**
 * Validates the input and replaces the title, details, team and priority of
 * the request with this id, keeping its id, status and creation time.
 * Returns a copy of it, or undefined if there is none. Throws a ZodError if
 * the input is invalid.
 */
export function updateRequest(id: string, input: unknown): Request | undefined {
  const request = requests().find((candidate) => candidate.id === id);
  if (!request) return undefined;
  Object.assign(request, requestInputSchema.parse(input));
  return { ...request };
}

/** Every request, newest first. */
export function listRequests(): Request[] {
  return requests()
    .map((request) => ({ ...request }))
    .reverse();
}
