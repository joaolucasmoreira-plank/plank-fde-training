import { connection } from "next/server";
import type { z } from "zod";

import { databaseUnavailable, reasonOf } from "@/lib/db";
import { createRequest, listRequests } from "@/lib/requests/store";

import {
  GetRequestsRequest,
  PostRequestsRequest,
  type GetRequestsResponse,
  type InvalidRequestResponse,
  type PostRequestsResponse,
  type RejectedRequestResponse,
  type UnavailableRequestsResponse,
} from "./types";

/** A valid request body is under 3 KB; anything past this is refused unread. */
const MAX_BODY_BYTES = 16 * 1024;

const noStore = { "Cache-Control": "no-store" };

function invalid(
  issues: z.core.$ZodIssue[] | InvalidRequestResponse["issues"],
) {
  return Response.json(
    {
      error: "Invalid request",
      // Only where and what: Zod issues can carry more than the client needs.
      issues: issues.map(({ path, message }) => ({
        path: path.map((key) => (typeof key === "symbol" ? String(key) : key)),
        message,
      })),
    } satisfies InvalidRequestResponse,
    { status: 400, headers: noStore },
  );
}

function refuse(status: 413 | 415, error: string) {
  return Response.json({ error } satisfies RejectedRequestResponse, {
    status,
    headers: noStore,
  });
}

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

/** Reads at most `limit` bytes of the body, or null if it is longer. */
async function readText(request: Request, limit: number) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function readJson(
  request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  // A JSON content type can't be sent cross-site without a CORS preflight,
  // so other sites can't post through a visitor's browser.
  const type = request.headers.get("content-type") ?? "";
  if (type.split(";")[0].trim().toLowerCase() !== "application/json") {
    return {
      ok: false,
      response: refuse(415, "Content-Type must be application/json"),
    };
  }

  const length = Number(request.headers.get("content-length"));
  const text =
    length > MAX_BODY_BYTES ? null : await readText(request, MAX_BODY_BYTES);
  if (text === null) {
    return { ok: false, response: refuse(413, "Body is too large") };
  }

  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return {
      ok: false,
      response: invalid([{ path: [], message: "Body must be valid JSON" }]),
    };
  }
}

export async function GET(request: Request) {
  // Never prerendered: the list changes with every new request.
  await connection();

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
  const json = await readJson(request);
  if (!json.ok) return json.response;

  const parsed = PostRequestsRequest.safeParse(json.body);
  if (!parsed.success) return invalid(parsed.error.issues);

  const created = await withDatabase(() => createRequest(parsed.data));
  if (!created.ok) return created.response;

  return Response.json(
    { request: created.value } satisfies PostRequestsResponse,
    { status: 201, headers: noStore },
  );
}
