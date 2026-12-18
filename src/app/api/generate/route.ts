import { after } from "next/server";

import { currentUser } from "@/lib/auth";
import { chatAvailable } from "@/lib/chat";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { streamInterface } from "@/lib/generate";
import { invalid, readJson } from "@/lib/json-body";
import { generateLimit, takeRateLimit } from "@/lib/rate-limit";
import { requestSummary } from "@/lib/requests/summary";

import {
  PostGenerateRequest,
  type TooManyGenerateResponse,
  type UnauthorizedGenerateResponse,
  type UnavailableGenerateResponse,
} from "./types";
import { withTrace } from "@/lib/tracing";

/** An edit sends the whole interface on screen; anything past this is refused unread. */
const MAX_BODY_BYTES = 256 * 1024;

const noStore = { "Cache-Control": "no-store" };

/**
 * The most seconds one interface may stream, on Vercel. The route sets no
 * `runtime`, so it runs on Node.js, which the SDKs and the database driver
 * need.
 */
export const maxDuration = 60;

function databaseDown(error: unknown): Response {
  if (!databaseUnavailable(error)) throw error;
  console.error(
    "The generate API couldn't reach the database:",
    reasonOf(error),
  );
  return Response.json(
    {
      error: "The database didn't answer",
    } satisfies UnavailableGenerateResponse,
    { status: 503, headers: noStore },
  );
}

export async function POST(request: Request) {
  // Each interface costs money and shows the company's requests.
  const user = await currentUser();
  if (!user) {
    return Response.json(
      { error: "Sign in first" } satisfies UnauthorizedGenerateResponse,
      { status: 401, headers: noStore },
    );
  }

  if (!chatAvailable()) {
    return Response.json(
      {
        error: "The model isn't available",
      } satisfies UnavailableGenerateResponse,
      { status: 503, headers: noStore },
    );
  }

  const json = await readJson(request, MAX_BODY_BYTES);
  if (!json.ok) return json.response;

  const parsed = PostGenerateRequest.safeParse(json.body);
  if (!parsed.success) return invalid(parsed.error.issues);

  // Counted only once the request is valid, just before the model runs; an
  // interface costs money, so without a count there's none.
  let limit;
  try {
    limit = await takeRateLimit(generateLimit, user.email);
  } catch (error) {
    return databaseDown(error);
  }
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" } satisfies TooManyGenerateResponse,
      {
        status: 429,
        headers: { ...noStore, "Retry-After": String(limit.retryAfter) },
      },
    );
  }

  // Read before the stream starts, so a database that doesn't answer is a
  // 503, never a stream that fails partway.
  let summary;
  try {
    summary = await requestSummary();
  } catch (error) {
    return databaseDown(error);
  }

  return withTrace({ tenant: user.email, keepAlive: after }, () =>
    streamInterface({
      prompt: parsed.data.prompt,
      currentSpec: parsed.data.currentSpec,
      summary,
      abortSignal: request.signal,
    }),
  );
}
