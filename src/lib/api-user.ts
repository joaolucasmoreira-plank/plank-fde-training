import "server-only";

import { currentUser } from "@/lib/auth";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { invalid, type Refused } from "@/lib/json-body";
import { atLeast, type Level } from "@/lib/levels";
import { Email } from "@/lib/people";
import { serviceOf } from "@/lib/services";

/** Who calls an API route: a signed-in person, or a service with a key. */
export type Caller = {
  /** What the rate limits count by: an email, or `service:` and a name. */
  id: string;
  /**
   * Who model calls are charged to: the id, and for a service, the email of
   * the person it says it calls for.
   */
  person: string;
  level: Level;
  /**
   * Whose memories and copies of web pages the chat reads and keeps. None for
   * a service: it may speak for many people, whose own would mix.
   */
  asker?: string;
};

const refused = (status: 401 | 403 | 503, error: string): Refused => ({
  ok: false,
  response: Response.json(
    { error },
    { status, headers: { "Cache-Control": "no-store" } },
  ),
});

/** The header where a service names the person it calls for. It's the service's word, so it gives no rights. */
const personHeader = "X-WorkBot-User";

async function serviceCaller(
  request: Request,
  key: string,
): Promise<{ ok: true; caller: Caller } | Refused> {
  let service;
  try {
    service = await serviceOf(key);
  } catch (error) {
    // Not a 401, which would say that the key no longer works.
    if (!databaseUnavailable(error)) throw error;
    console.error("The API couldn't check a key:", reasonOf(error));
    return refused(503, "The database didn't answer");
  }
  if (service === "expired") return refused(401, "This key has expired");
  if (service === "unknown") return refused(401, "This key isn't valid");

  const id = `service:${service.name}`;
  const header = request.headers.get(personHeader);
  if (header === null) {
    return { ok: true, caller: { id, person: id, level: service.level } };
  }
  const email = Email.safeParse(header);
  if (!email.success) {
    const issues = email.error.issues.map(({ message }) => ({
      path: [personHeader],
      message,
    }));
    return { ok: false, response: invalid(issues) };
  }
  const person = `${id} - ${email.data}`;
  return { ok: true, caller: { id, person, level: service.level } };
}

/**
 * Who calls an API route, if they have the level it needs, or the answer that
 * refuses them: 401 when nobody is signed in or the key doesn't work, 403 when
 * the level is too low. A request that sends a key (`Authorization: Bearer
 * wb_…`) is judged by it alone, even from a signed-in browser.
 */
export async function apiUser(
  request: Request,
  needed: Level,
): Promise<{ ok: true; caller: Caller } | Refused> {
  const key = /^Bearer(?:\s+(.*))?$/i.exec(
    request.headers.get("Authorization") ?? "",
  );
  let caller: Caller;
  if (key) {
    const service = await serviceCaller(request, key[1] ?? "");
    if (!service.ok) return service;
    caller = service.caller;
  } else {
    const user = await currentUser();
    if (!user) return refused(401, "Sign in first");
    const { email, level } = user;
    caller = { id: email, person: email, level, asker: email };
  }
  return atLeast(caller.level, needed)
    ? { ok: true, caller }
    : refused(403, "Your access level doesn't allow this");
}
