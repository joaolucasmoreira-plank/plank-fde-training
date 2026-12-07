import { NextResponse, type NextRequest } from "next/server";

import { isPolicySlug } from "@/lib/policy-slugs";

export const config = {
  matcher: "/policies/:slug",
};

function slugOf(request: NextRequest): string {
  const raw = request.nextUrl.pathname.slice("/policies/".length);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw; // Malformed escapes are never a policy.
  }
}

/**
 * Answers an unknown /policies/<slug> with a 404 status. The page shows the
 * not-found UI on its own, but with Cache Components it has already sent a
 * 200 by then.
 */
export function proxy(request: NextRequest) {
  if (isPolicySlug(slugOf(request))) return NextResponse.next();
  return NextResponse.rewrite(new URL("/_not-found", request.url), {
    status: 404,
  });
}
