import "server-only";

import { currentUser, type User } from "@/lib/auth";
import type { Refused } from "@/lib/json-body";
import { atLeast, type Level } from "@/lib/levels";

/**
 * The signed-in person, if they have the level an API route needs, or the
 * answer that refuses them: 401 when nobody is signed in, 403 when their level
 * is too low.
 */
export async function apiUser(
  needed: Level,
): Promise<{ ok: true; user: User } | Refused> {
  const user = await currentUser();
  if (user && atLeast(user.level, needed)) return { ok: true, user };
  const [error, status] = user
    ? ["Your access level doesn't allow this", 403]
    : ["Sign in first", 401];
  return {
    ok: false,
    response: Response.json(
      { error },
      { status: status as number, headers: { "Cache-Control": "no-store" } },
    ),
  };
}
