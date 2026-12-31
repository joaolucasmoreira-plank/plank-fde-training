import { connection } from "next/server";

import { requestProperties, track } from "@/lib/analytics";
import { apiUser } from "@/lib/api-user";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { invalid, readJson } from "@/lib/json-body";
import { requestCreationLimit, takeRateLimit } from "@/lib/rate-limit";
import { createRequest, listRequests } from "@/lib/requests/store";

import {
  GetRequestsRequest,
  PostRequestsRequest,
  type GetRequestsResponse,
  type PostRequestsResponse,
  type TooManyRequestsResponse,
  type UnavailableRequestsResponse,
} from "./types";

/** A valid request body is under 3 KB; anything past this is refused unread. */
const MAX_BODY_BYTES = 16 * 1024;

const noStore = { "Cache-Control": "no-store" };

/**
 * Runs a read or write on the store, or answers 503 when the database didn't
 * answer. The reason is logged on the server and kept out of the answer. Any
 * other error, such as bad SQL or a stored row the schema refuses, is a bug,
 * so it's rethrown and ends as a 500.
 */
async function withDatabase<T>(
  work: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; response: Response }> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    if (!databaseUnavailable(error)) throw error;
    console.error(
      "The requests API couldn't reach the database:",
      reasonOf(error),
    );
    return {
      ok: false,
      response: Response.json(
        {
          error: "The database didn't answer",
        } satisfies UnavailableRequestsResponse,
        { status: 503, headers: noStore },
      ),
    };
  }
}

export async function GET(request: Request) {
  // Never prerendered: the list changes with every new request.
  await connection();
  const reader = await apiUser(request, "viewer");
  if (!reader.ok) return reader.response;

  const query = Object.fromEntries(new URL(request.url).searchParams);
  const parsed = GetRequestsRequest.safeParse(query);
  if (!parsed.success) return invalid(parsed.error.issues);

  const listed = await withDatabase(() => listRequests());
  if (!listed.ok) return listed.response;

  return Response.json(
    { requests: listed.value } satisfies GetRequestsResponse,
    { headers: noStore },
  );
}

export async function POST(request: Request) {
  const signedIn = await apiUser(request, "agent");
  if (!signedIn.ok) return signedIn.response;
  const { caller } = signedIn;
  const json = await readJson(request, MAX_BODY_BYTES);
  if (!json.ok) return json.response;

  const parsed = PostRequestsRequest.safeParse(json.body);
  if (!parsed.success) return invalid(parsed.error.issues);

  // Counted only once the request is valid, shared with the intake form.
  const limited = await withDatabase(() =>
    takeRateLimit(requestCreationLimit, caller.id),
  );
  if (!limited.ok) return limited.response;
  if (!limited.value.allowed) {
    return Response.json(
      { error: "Too many requests" } satisfies TooManyRequestsResponse,
      {
        status: 429,
        headers: {
          ...noStore,
          "Retry-After": String(limited.value.retryAfter),
        },
      },
    );
  }

  const created = await withDatabase(() => createRequest(parsed.data));
  if (!created.ok) return created.response;
  // Counted in the intake funnel like the request form's, since generated
  // pages file through here.
  await track("request_submitted", {
    ...requestProperties(created.value),
    channel: "page",
  });

  return Response.json(
    { request: created.value } satisfies PostRequestsResponse,
    { status: 201, headers: noStore },
  );
}
