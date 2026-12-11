// The visitor cookie's name and shape, shared by src/proxy.ts, which sets the
// cookie, and src/lib/visitor.ts, which reads it. No imports: the proxy runs
// apart from the app, on every page request.

/** The cookie holding a visitor's random id, which analytics events carry. */
export const VISITOR_COOKIE = "visitor";

/** A visitor id is a random UUID, never anything a person typed. */
export function isVisitorId(value: string | undefined): value is string {
  return (
    value !== undefined &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}
