// Shared by src/proxy.ts, which sets the cookie, and src/lib/analytics.tsx,
// which reads it. No server-only import: the proxy runs apart from the app.

/** The cookie holding a visitor's random id, which analytics events carry. */
export const VISITOR_COOKIE = "visitor";

/** A visitor id is a random UUID, never anything a person typed. */
export function isVisitorId(value: string | undefined): value is string {
  return (
    value !== undefined &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}
