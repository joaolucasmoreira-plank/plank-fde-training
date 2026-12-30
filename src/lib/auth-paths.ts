import { entityLinks } from "@/lib/entity-links";

// What the proxy needs to know about sign-in. Not server-only, so
// src/proxy.ts can import it; src/lib/auth.ts makes the real check.

/** The cookie Neon Auth keeps the session in, once someone signs in. */
export const SESSION_COOKIE = "__Secure-neon-auth.session_token";

/**
 * The paths only a signed-in person may open: chat, dashboards, requests,
 * settings, the admin area, the voice line, the knowledge base, and the pages
 * of the entities open to anyone signed in.
 */
const guardedRoots = [
  "/chat",
  "/dashboards",
  "/requests",
  "/settings",
  "/admin",
  "/voice",
  "/knowledge",
  ...entityLinks.user.map(({ href }) => href),
];

/** Whether `pathname` is one of the guarded paths, or under one. */
export function isGuardedPath(pathname: string): boolean {
  return guardedRoots.some(
    (root) => pathname === root || pathname.startsWith(`${root}/`),
  );
}

/**
 * `value` if it's a path on this site, such as `/requests/new?x=1`, or
 * `fallback` otherwise. Keeps a `next` parameter from sending someone to
 * another site after they sign in.
 */
export function safeNext(value: unknown, fallback = "/requests"): string {
  if (typeof value !== "string") return fallback;
  if (!value.startsWith("/") || value.startsWith("//")) return fallback;
  // Browsers read a backslash as a slash and drop control characters, so
  // "/\evil.com" and "/\t/evil.com" would leave the site too.
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  return value;
}

/** Where a signed-out visit to `path` goes to sign in, and back. */
export function signInUrl(path: string): string {
  return `/sign-in?next=${encodeURIComponent(safeNext(path))}`;
}
