import { after } from "next/server";

import { requestProperties, track } from "@/lib/analytics";
import { currentUser } from "@/lib/auth";
import { chatAvailable, chatModel } from "@/lib/chat";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { intake } from "@/lib/intake";
import { invalid, readJson } from "@/lib/json-body";
import { requestCreationLimit, takeRateLimit } from "@/lib/rate-limit";

import {
  PostIntakeRequest,
  type BadTriageIntakeResponse,
  type PostIntakeResponse,
  type TooManyIntakeResponse,
  type UnauthorizedIntakeResponse,
  type UnavailableIntakeResponse,
} from "./types";
import { withTrace } from "@/lib/tracing";

/**
 * A 10,000-character message is at most 40 KB of UTF-8, and a little more
 * once escaped as JSON; anything past this is refused unread.
 */
const MAX_BODY_BYTES = 64 * 1024;

const noStore = { "Cache-Control": "no-store" };

/**
 * The most seconds one intake may take, on Vercel: triage gives up on the
 * model well before. The route sets no `runtime`, so it runs on Node.js,
 * which the SDKs and the database driver need.
 */
export const maxDuration = 60;

function unavailable(error: UnavailableIntakeResponse["error"]): Response {
  return Response.json({ error } satisfies UnavailableIntakeResponse, {
    status: 503,
    headers: noStore,
  });
}

/** The 503 for a database that didn't answer; any other error is a bug. */
function databaseDown(error: unknown): Response {
  if (!databaseUnavailable(error)) throw error;
  console.error("The intake API couldn't reach the database:", reasonOf(error));
  return unavailable("The database didn't answer");
}

export async function POST(request: Request) {
  // Each message costs a model call and files a request.
  const user = await currentUser();
  if (!user) {
    return Response.json(
      { error: "Sign in first" } satisfies UnauthorizedIntakeResponse,
      { status: 401, headers: noStore },
    );
  }
  if (!chatAvailable()) return unavailable("The model isn't available");

  const json = await readJson(request, MAX_BODY_BYTES);
  if (!json.ok) return json.response;

  const parsed = PostIntakeRequest.safeParse(json.body);
  if (!parsed.success) return invalid(parsed.error.issues);

  // Counted only once the message is valid, just before the model runs, and
  // shared with the request form and POST /api/requests.
  let limit;
  try {
    limit = await takeRateLimit(requestCreationLimit, user.email);
  } catch (error) {
    return databaseDown(error);
  }
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" } satisfies TooManyIntakeResponse,
      {
        status: 429,
        headers: { ...noStore, "Retry-After": String(limit.retryAfter) },
      },
    );
  }

  let result;
  try {
    result = await withTrace({ tenant: "api", keepAlive: after }, () =>
      intake(parsed.data.message, chatModel("small"), request.signal),
    );
  } catch (error) {
    return databaseDown(error);
  }
  if (!result.ok) {
    if (result.reason === "unavailable") {
      return unavailable("The model didn't answer");
    }
    return Response.json(
      {
        error: "The model's triage wasn't a valid request",
      } satisfies BadTriageIntakeResponse,
      { status: 502, headers: noStore },
    );
  }

  // Counted in the intake funnel alongside the form's.
  await track("request_submitted", {
    ...requestProperties(result.request),
    channel: "api",
  });

  return Response.json(
    { request: result.request } satisfies PostIntakeResponse,
    { status: 201, headers: noStore },
  );
}
