import { connection } from "next/server";
import type { z } from "zod";

import { logActivity } from "@/lib/posthog-logger";
import { captureServerEvent } from "@/lib/posthog-server";
import { createRequest, listRequests } from "@/lib/requests/store";

import {
  GetRequestsRequest,
  PostRequestsRequest,
  type GetRequestsResponse,
  type InvalidRequestResponse,
  type PostRequestsResponse,
  type RejectedRequestResponse,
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

  return Response.json(
    { requests: await listRequests() } satisfies GetRequestsResponse,
    { headers: noStore },
  );
}

export async function POST(request: Request) {
  const json = await readJson(request);
  if (!json.ok) return json.response;

  const parsed = PostRequestsRequest.safeParse(json.body);
  if (!parsed.success) return invalid(parsed.error.issues);

  const created = await createRequest(parsed.data);
  await captureServerEvent("request_submitted", {
    request_id: created.id,
    team: created.team,
    priority: created.priority,
    source: "api",
  });
  logActivity("Request created through the API", {
    request_id: created.id,
    team: created.team,
    priority: created.priority,
  });

  return Response.json(
    {
      request: created,
    } satisfies PostRequestsResponse,
    { status: 201, headers: noStore },
  );
}
