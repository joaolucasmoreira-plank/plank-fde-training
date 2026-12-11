import { type NextRequest, NextResponse } from "next/server";

import { isGuardedPath, SESSION_COOKIE, signInUrl } from "@/lib/auth-paths";
import { isPolicySlug } from "@/lib/policy-slugs";
import { isVisitorId, VISITOR_COOKIE } from "@/lib/visitor-cookie";

export const config = {
  // Pages and the Server Actions they post to. Not the API, Next.js's own
  // files, or the icon and robots.txt.
  matcher: ["/((?!api|_next|favicon.ico|icon.svg|robots.txt).*)"],
};

const oneYear = 60 * 60 * 24 * 365;

/** The slug of a /policies/<slug> page, or undefined for any other path. */
function policySlugOf(request: NextRequest): string | undefined {
  const match = /^\/policies\/([^/]+)$/.exec(request.nextUrl.pathname);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1]; // Malformed escapes are never a policy.
  }
}

/**
 * Gives every visitor a `visitor` cookie holding a random id, so analytics
 * can follow one visit through the intake funnel without knowing who it is.
 *
 * Also answers an unknown /policies/<slug> with a 404 status. The page shows
 * the not-found UI on its own, but with Cache Components it has already sent
 * a 200 by then.
 *
 * Sends a visit to a sign-in-only page (src/lib/auth-paths.ts) without a
 * session cookie to sign in first, with a real redirect for the same reason.
 * Only a quick look at the cookie: each page still checks the session itself
 * (src/lib/auth.ts).
 */
export function proxy(request: NextRequest) {
  const visitor = isVisitorId(request.cookies.get(VISITOR_COOKIE)?.value)
    ? undefined
    : crypto.randomUUID();
  // Set a new id on the request too, so this visit's first page has it.
  if (visitor) request.cookies.set(VISITOR_COOKIE, visitor);
  const init = { request: { headers: request.headers } };

  const { pathname, search } = request.nextUrl;
  const slug = policySlugOf(request);
  const response =
    isGuardedPath(pathname) &&
    (request.method === "GET" || request.method === "HEAD") &&
    !request.cookies.has(SESSION_COOKIE)
      ? NextResponse.redirect(
          new URL(signInUrl(pathname + search), request.url),
        )
      : slug !== undefined && !isPolicySlug(slug)
        ? NextResponse.rewrite(new URL("/_not-found", request.url), {
            ...init,
            status: 404,
          })
        : NextResponse.next(init);

  if (visitor) {
    response.cookies.set({
      name: VISITOR_COOKIE,
      value: visitor,
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      path: "/",
      maxAge: oneYear,
    });
  }
  return response;
}
