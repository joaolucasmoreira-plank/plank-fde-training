// How the API routes read a JSON body and refuse a bad one, so every route
// answers the same way: 415 for another content type, 413 for a body over the
// route's limit, and 400, in one shape, for malformed JSON or invalid input.
// src/app/api/CLAUDE.md has the rules.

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

/** A body refused before it is read: wrong content type (415) or too large (413). */
export function refuse(status: 413 | 415, error: string): Response {
  return Response.json({ error } satisfies { error: string }, {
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

/** Reads a JSON body of at most `maxBytes`, or the answer that refuses it. */
export async function readJson(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; body: unknown } | Refused> {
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
  const text = length > maxBytes ? null : await readText(request, maxBytes);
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
