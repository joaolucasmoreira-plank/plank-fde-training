import { currentUser } from "@/lib/auth";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { invalid, readForm } from "@/lib/json-body";
import { takeRateLimit, transcriptionLimit } from "@/lib/rate-limit";
import {
  BadTranscriptError,
  maxAudioBytes,
  transcribe,
  TranscriberError,
  transcriptionAvailable,
  UnreadableAudioError,
} from "@/lib/transcribe";

import {
  PostTranscribeForm,
  type BadAnswerTranscribeResponse,
  type PostTranscribeResponse,
  type TooManyTranscribeResponse,
  type UnauthorizedTranscribeResponse,
  type UnavailableTranscribeResponse,
} from "./types";

/** A 1 MB clip, and the form's boundaries and headers around it. */
const MAX_FORM_BYTES = maxAudioBytes + 64 * 1024;

const noStore = { "Cache-Control": "no-store" };

/** The most seconds one clip may take on Vercel: ffmpeg, then Cohere's 20. */
export const maxDuration = 60;

function unavailable(error: UnavailableTranscribeResponse["error"]): Response {
  return Response.json({ error } satisfies UnavailableTranscribeResponse, {
    status: 503,
    headers: noStore,
  });
}

export async function POST(request: Request) {
  // Each clip costs a call to Cohere.
  const user = await currentUser();
  if (!user) {
    return Response.json(
      { error: "Sign in first" } satisfies UnauthorizedTranscribeResponse,
      { status: 401, headers: noStore },
    );
  }
  if (!transcriptionAvailable()) {
    return unavailable("The transcriber isn't available");
  }

  const body = await readForm(request, MAX_FORM_BYTES);
  if (!body.ok) return body.response;
  const parsed = PostTranscribeForm.safeParse({
    audio: body.form.get("audio"),
  });
  if (!parsed.success) return invalid(parsed.error.issues);

  let limit;
  try {
    limit = await takeRateLimit(transcriptionLimit, user.email);
  } catch (error) {
    if (!databaseUnavailable(error)) throw error;
    console.error(
      "The transcribe API couldn't reach the database:",
      reasonOf(error),
    );
    return unavailable("The database didn't answer");
  }
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" } satisfies TooManyTranscribeResponse,
      {
        status: 429,
        headers: { ...noStore, "Retry-After": String(limit.retryAfter) },
      },
    );
  }

  let text;
  try {
    text = await transcribe(
      new Uint8Array(await parsed.data.audio.arrayBuffer()),
      request.signal,
    );
  } catch (error) {
    if (error instanceof UnreadableAudioError) {
      console.error(
        "The transcribe API couldn't read a clip:",
        reasonOf(error.cause),
      );
      return invalid([{ path: ["audio"], message: error.message }]);
    }
    if (error instanceof BadTranscriptError) {
      console.error("The transcribe API got a bad answer:", error.message);
      return Response.json(
        {
          error: "The transcriber's answer wasn't valid",
        } satisfies BadAnswerTranscribeResponse,
        { status: 502, headers: noStore },
      );
    }
    if (!(error instanceof TranscriberError)) throw error;
    console.error("The transcribe API's transcriber failed:", reasonOf(error));
    return unavailable("The transcriber didn't answer");
  }

  return Response.json({ text } satisfies PostTranscribeResponse, {
    headers: noStore,
  });
}
