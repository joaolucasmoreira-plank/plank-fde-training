// How the API routes read a JSON body and refuse a bad one, so every route
// answers the same way: 415 for another content type, 413 for a body over the
// route's limit, and 400, in one shape, for malformed JSON or invalid input.
// src/app/api/AGENTS.md has the rules.

/** Where and what went wrong, and nothing else: Zod issues can carry the input back. */
export type Issue = { path: (string | number)[]; message: string };

/** A body a route refused, as the answer to send. */
export type Refused = { ok: false; response: Response };

const noStore = { "Cache-Control": "no-store" };

/** The 400 every route sends for input it can't take. */
export function invalid(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): Response {
  return Response.json(
    {
      error: "Invalid request",
      issues: issues.map(({ path, message }) => ({
        path: path.map((key) =>
          typeof key === "symbol" ? String(key) : key,
        ) as Issue["path"],
        message,
      })),
    } satisfies { error: "Invalid request"; issues: Issue[] },
    { status: 400, headers: noStore },
  );
}

/** A body refused before it is read: from another site (403), wrong content type (415) or too large (413). */
export function refuse(status: 403 | 413 | 415, error: string): Response {
  return Response.json({ error } satisfies { error: string }, {
    status,
    headers: noStore,
  });
}

/** Reads at most `limit` bytes of the body: null if it is longer, "failed" if its stream fails. */
async function readBytes(request: Request, limit: number) {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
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
  } catch {
    return "failed";
  }
  return Buffer.concat(chunks);
}

/** The content type without its parameters, in lower case. */
function mediaTypeOf(request: Request): string {
  const type = request.headers.get("content-type") ?? "";
  return type.split(";")[0].trim().toLowerCase();
}

/** Whether the body is sent as multipart form data. */
export function isMultipart(request: Request): boolean {
  return mediaTypeOf(request) === "multipart/form-data";
}

/**
 * Reads the body as it was sent: null when it's over `maxBytes`, unread if the
 * Content-Length says so, or "failed" when its stream fails.
 */
export function readCapped(request: Request, maxBytes: number) {
  const length = Number(request.headers.get("content-length"));
  return length > maxBytes ? null : readBytes(request, maxBytes);
}

/**
 * Reads a multipart form body of at most `maxBytes`, or the answer that
 * refuses it. A browser sends a cross-site form without a preflight, so a
 * request a browser says came from another site is refused (403) before it is
 * read; one without the header, such as curl's, is read.
 */
export async function readForm(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; form: FormData } | Refused> {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") {
    return { ok: false, response: refuse(403, "Cross-site forms are refused") };
  }
  if (!isMultipart(request)) {
    return {
      ok: false,
      response: refuse(415, "Content-Type must be multipart/form-data"),
    };
  }
  const bytes = await readCapped(request, maxBytes);
  if (bytes === null) {
    return { ok: false, response: refuse(413, "Body is too large") };
  }
  if (bytes === "failed") {
    return {
      ok: false,
      response: invalid([
        { path: [], message: "Body must be valid form data" },
      ]),
    };
  }
  try {
    const form = await new Response(bytes, {
      headers: { "content-type": request.headers.get("content-type")! },
    }).formData();
    return { ok: true, form };
  } catch {
    return {
      ok: false,
      response: invalid([
        { path: [], message: "Body must be valid form data" },
      ]),
    };
  }
}

/** Reads a JSON body of at most `maxBytes`, or the answer that refuses it. */
export async function readJson(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; body: unknown } | Refused> {
  // A JSON content type can't be sent cross-site without a CORS preflight,
  // so other sites can't post through a visitor's browser.
  if (mediaTypeOf(request) !== "application/json") {
    return {
      ok: false,
      response: refuse(415, "Content-Type must be application/json"),
    };
  }

  const bytes = await readCapped(request, maxBytes);
  if (bytes === null) {
    return { ok: false, response: refuse(413, "Body is too large") };
  }

  try {
    if (bytes === "failed") throw new Error("The body's stream failed");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return {
      ok: false,
      response: invalid([{ path: [], message: "Body must be valid JSON" }]),
    };
  }
}
