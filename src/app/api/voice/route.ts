import { after } from "next/server";

import { requestProperties, track } from "@/lib/analytics";
import { currentUser } from "@/lib/auth";
import { chatAvailable, chatModel } from "@/lib/chat";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { invalid, readJson } from "@/lib/json-body";
import {
  chatReplyLimit,
  requestCreationLimit,
  takeRateLimit,
} from "@/lib/rate-limit";
import { withTrace } from "@/lib/tracing";
import { voiceTurn } from "@/lib/voice";

import {
  PostVoiceRequest,
  type BadAnswerVoiceResponse,
  type PostVoiceResponse,
  type TooManyVoiceResponse,
  type UnauthorizedVoiceResponse,
  type UnavailableVoiceResponse,
} from "./types";

/** 10 turns of 1,000 characters are at most 40 KB of UTF-8, a little more as JSON. */
const MAX_BODY_BYTES = 64 * 1024;

const noStore = { "Cache-Control": "no-store" };

/**
 * The most seconds one turn may take on Vercel: WorkBot's line gives up on the
 * model after 20 and intake's triage after 30, which leaves 10 for the
 * database.
 */
export const maxDuration = 60;

function unavailable(error: UnavailableVoiceResponse["error"]): Response {
  return Response.json({ error } satisfies UnavailableVoiceResponse, {
    status: 503,
    headers: noStore,
  });
}

function tooMany(retryAfter: number): Response {
  return Response.json(
    { error: "Too many requests" } satisfies TooManyVoiceResponse,
    {
      status: 429,
      headers: { ...noStore, "Retry-After": String(retryAfter) },
    },
  );
}

/** The 503 for a database that didn't answer; any other error is a bug. */
function databaseDown(error: unknown): Response {
  if (!databaseUnavailable(error)) throw error;
  console.error("The voice API couldn't reach the database:", reasonOf(error));
  return unavailable("The database didn't answer");
}

export async function POST(request: Request) {
  // Each turn costs a model call, and the last one files a request.
  const user = await currentUser();
  if (!user) {
    return Response.json(
      { error: "Sign in first" } satisfies UnauthorizedVoiceResponse,
      { status: 401, headers: noStore },
    );
  }
  if (!chatAvailable()) return unavailable("The model isn't available");

  const json = await readJson(request, MAX_BODY_BYTES);
  if (!json.ok) return json.response;

  const parsed = PostVoiceRequest.safeParse(json.body);
  if (!parsed.success) return invalid(parsed.error.issues);

  let result;
  try {
    // Each turn is a reply, counted with the chat's; a filing is also a new
    // request, counted with the form's just before intake runs.
    const limit = await takeRateLimit(chatReplyLimit, user.email);
    if (!limit.allowed) return tooMany(limit.retryAfter);
    result = await withTrace({ tenant: user.email, keepAlive: after }, () =>
      voiceTurn(parsed.data.turns, chatModel("small"), {
        canFile: () => takeRateLimit(requestCreationLimit, user.email),
        abortSignal: request.signal,
      }),
    );
  } catch (error) {
    return databaseDown(error);
  }

  if (!result.ok) {
    if (result.reason === "limited") return tooMany(result.retryAfter);
    if (result.reason === "unavailable") {
      return unavailable("The model didn't answer");
    }
    return Response.json(
      {
        error: "The model's answer wasn't valid",
      } satisfies BadAnswerVoiceResponse,
      { status: 502, headers: noStore },
    );
  }

  if (result.request) {
    // Counted in the intake funnel alongside the form's and the API's.
    await track("request_submitted", {
      ...requestProperties(result.request),
      channel: "voice",
    });
  }

  return Response.json(
    { say: result.say, request: result.request } satisfies PostVoiceResponse,
    { status: result.request ? 201 : 200, headers: noStore },
  );
}
