import { requestProperties, track } from "@/lib/analytics";
import { currentUser } from "@/lib/auth";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { ingest, UnreadablePageError } from "@/lib/documents";
import {
  BadAnswerError,
  UnfitDocumentError,
  type MediaType,
  type Source,
} from "@/lib/extract";
import { invalid, isMultipart, readForm, readJson } from "@/lib/json-body";
import { requestCreationLimit, takeRateLimit } from "@/lib/rate-limit";
import { canRun, modelFor } from "@/lib/routing";
import { withTrace } from "@/lib/tracing";
import { maxUploadBytes } from "@/lib/upload";

import {
  PostDocumentsForm,
  PostDocumentsRequest,
  type BadReadingDocumentsResponse,
  type PostDocumentsResponse,
  type TooManyDocumentsResponse,
  type UnauthorizedDocumentsResponse,
  type UnavailableDocumentsResponse,
} from "./types";

/** 20,000 characters escaped as JSON fit well within this. */
const MAX_JSON_BYTES = 128 * 1024;

/** A 4 MB file, and the form's boundaries and headers around it. */
const MAX_FORM_BYTES = maxUploadBytes + 64 * 1024;

const noStore = { "Cache-Control": "no-store" };

/** The body's field each kind of source came in. */
const fieldOf: Record<Source["kind"], string> = {
  text: "text",
  url: "url",
  file: "document",
};

/**
 * The most seconds one document may take, on Vercel: two model calls, the
 * second retried up to 3 times. Runs on Node.js, which the SDKs need.
 */
export const maxDuration = 120;

function unavailable(error: UnavailableDocumentsResponse["error"]): Response {
  return Response.json({ error } satisfies UnavailableDocumentsResponse, {
    status: 503,
    headers: noStore,
  });
}

/** The document as a source, and its name, or the answer that refuses the body. */
async function readDocument(
  request: Request,
): Promise<
  { ok: true; source: Source; name: string } | { ok: false; response: Response }
> {
  if (isMultipart(request)) {
    const body = await readForm(request, MAX_FORM_BYTES);
    if (!body.ok) return body;
    const parsed = PostDocumentsForm.safeParse({
      document: body.form.get("document"),
    });
    if (!parsed.success) {
      return { ok: false, response: invalid(parsed.error.issues) };
    }
    const file = parsed.data.document;
    return {
      ok: true,
      name: file.name,
      source: {
        kind: "file",
        data: new Uint8Array(await file.arrayBuffer()),
        mediaType: file.type as MediaType,
      },
    };
  }
  const body = await readJson(request, MAX_JSON_BYTES);
  if (!body.ok) return body;
  const parsed = PostDocumentsRequest.safeParse(body.body);
  if (!parsed.success) {
    return { ok: false, response: invalid(parsed.error.issues) };
  }
  return "url" in parsed.data
    ? {
        ok: true,
        // The address may carry a token in its query string or credentials:
        // the name keeps only where the document came from.
        name: sourceName(parsed.data.url),
        source: { kind: "url", url: parsed.data.url },
      }
    : {
        ok: true,
        name: "Text",
        source: { kind: "text", text: parsed.data.text },
      };
}

/** An address without its query string, fragment, username and password. */
function sourceName(address: string): string {
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
}

export async function POST(request: Request) {
  // Each document costs two model calls and files a request.
  const user = await currentUser();
  if (!user) {
    return Response.json(
      { error: "Sign in first" } satisfies UnauthorizedDocumentsResponse,
      { status: 401, headers: noStore },
    );
  }
  if (!canRun("triage", "extract"))
    return unavailable("The model isn't available");

  const document = await readDocument(request);
  if (!document.ok) return document.response;

  // Counted only once the document is valid, shared with the request form,
  // POST /api/requests and POST /api/intake.
  let limit;
  try {
    limit = await takeRateLimit(requestCreationLimit, user.email);
  } catch (error) {
    if (!databaseUnavailable(error)) throw error;
    console.error(
      "The documents API couldn't reach the database:",
      reasonOf(error),
    );
    return unavailable("The database didn't answer");
  }
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" } satisfies TooManyDocumentsResponse,
      {
        status: 429,
        headers: { ...noStore, "Retry-After": String(limit.retryAfter) },
      },
    );
  }

  let filed;
  try {
    filed = await withTrace({ tenant: "api" }, () =>
      ingest(
        document.source,
        document.name,
        { triage: modelFor("triage"), extract: modelFor("extract") },
        {
          web: { signal: request.signal },
        },
      ),
    );
  } catch (error) {
    if (error instanceof UnreadablePageError) {
      return invalid([{ path: ["url"], message: error.message }]);
    }
    if (error instanceof UnfitDocumentError) {
      return invalid([
        { path: [fieldOf[document.source.kind]], message: error.message },
      ]);
    }
    if (error instanceof BadAnswerError) {
      console.error("The documents API got a bad reading:", error.message);
      return Response.json(
        {
          error: "The model's reading wasn't a valid document",
        } satisfies BadReadingDocumentsResponse,
        { status: 502, headers: noStore },
      );
    }
    if (databaseUnavailable(error)) {
      console.error(
        "The documents API couldn't reach the database:",
        reasonOf(error),
      );
      return unavailable("The database didn't answer");
    }
    console.error("The documents API's model didn't answer:", reasonOf(error));
    return unavailable("The model didn't answer");
  }

  await track("request_submitted", {
    ...requestProperties(filed.request),
    channel: "document",
  });

  return Response.json(
    {
      request: filed.request,
      document: filed.document,
    } satisfies PostDocumentsResponse,
    { status: 201, headers: noStore },
  );
}
