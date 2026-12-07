import "server-only";

import { requestInputSchema, type Request } from "./schema";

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

/** Every request, newest first. */
export function listRequests(): Request[] {
  return requests()
    .map((request) => ({ ...request }))
    .reverse();
}
