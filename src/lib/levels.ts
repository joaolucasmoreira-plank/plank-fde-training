// What each access level may do. No server code here, so the forms can list
// the levels too. src/lib/auth.ts checks them, on every page, action and route.

/**
 * From the lowest: a viewer reads requests, policies and the knowledge base;
 * an agent also creates and changes requests, and uses everything that calls
 * a model; an admin also opens the admin area.
 */
export const levels = ["viewer", "agent", "admin"] as const;
export type Level = (typeof levels)[number];

/** Whether someone with `level` may do what needs `needed`. */
export function atLeast(level: Level, needed: Level): boolean {
  return levels.indexOf(level) >= levels.indexOf(needed);
}
