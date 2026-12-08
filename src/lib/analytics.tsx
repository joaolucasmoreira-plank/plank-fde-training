import "server-only";

import { cookies, headers } from "next/headers";
import { after, connection } from "next/server";
import { Suspense } from "react";

import { config, type PostHog } from "@/lib/config";
import type { Priority, Status, Team } from "@/lib/requests/model";
import { isVisitorId, VISITOR_COOKIE } from "@/lib/visitor";

/**
 * Every event and the properties it carries. Properties name records (ids)
 * and fixed choices, never text a person typed, so no event holds personal
 * data.
 */
export type Events = {
  request_form_viewed: Record<string, never>;
  request_submitted: { requestId: string; team: Team; priority: Priority };
  request_viewed: { requestId: string; team: Team; status: Status };
  request_status_changed: { requestId: string; team: Team; status: Status };
  /** The status is the one the request had when it was deleted. */
  request_deleted: { requestId: string; team: Team; status: Status };
};

export type EventName = keyof Events;

/**
 * Sends an event to PostHog once the response is done, so it never slows a
 * page or action. Does nothing without POSTHOG_KEY, or without a visitor
 * cookie, which src/proxy.ts sets. Every event also carries `environment`
 * (production, preview or development), so PostHog can leave test traffic
 * out.
 */
export async function track<E extends EventName>(
  event: E,
  properties: Events[E],
): Promise<void> {
  // Read the cookie first, even without a key: it makes a page that tracks
  // render on each visit, never once at build time, whatever the build's
  // environment held. And inside `after`, a Server Component can't read it.
  const visitor = (await cookies()).get(VISITOR_COOKIE)?.value;
  const posthog = config.posthog;
  if (!posthog || !isVisitorId(visitor)) return;

  const timestamp = new Date().toISOString();
  after(() => send(posthog, { event, visitor, properties, timestamp }));
}

async function send(
  { key, host }: PostHog,
  {
    event,
    visitor,
    properties,
    timestamp,
  }: {
    event: EventName;
    visitor: string;
    properties: Record<string, unknown>;
    timestamp: string;
  },
): Promise<void> {
  try {
    const response = await fetch(`${host}/i/v0/e/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        event,
        distinct_id: visitor,
        timestamp,
        properties: {
          ...properties,
          // Previews share production's PostHog project.
          environment: config.environment,
          // No person profile, and no location from the sender's IP address,
          // which is this server's anyway.
          $process_person_profile: false,
          $geoip_disable: true,
        },
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      console.error(`PostHog refused the ${event} event: ${response.status}`);
    }
  } catch (error) {
    console.error(
      `Sending the ${event} event to PostHog failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function SendEvent<E extends EventName>({
  event,
  properties,
}: {
  event: E;
  properties: Events[E];
}) {
  // Only for a real request: never while a link prefetches the page.
  await connection();
  if (isPageVisit(await headers())) await track(event, properties);
  return null;
}

/**
 * Whether a page renders because someone opened it, not because a Server
 * Action re-renders it, as `refresh()` does after changing a status. With
 * JavaScript, an action's request carries a Next-Action header; without it,
 * the browser posts the form itself.
 */
export function isPageVisit(requestHeaders: Headers): boolean {
  const type = requestHeaders.get("content-type") ?? "";
  return (
    !requestHeaders.has("next-action") &&
    !type.startsWith("multipart/form-data") &&
    !type.startsWith("application/x-www-form-urlencoded")
  );
}

/**
 * Sends an event when someone opens a page: a page view. Not when a link
 * prefetches the page, or a Server Action re-renders it. It renders nothing,
 * inside its own Suspense boundary, because it reads the request.
 */
export function Track<E extends EventName>(props: {
  event: E;
  properties: Events[E];
}) {
  return (
    <Suspense fallback={null}>
      <SendEvent {...props} />
    </Suspense>
  );
}
