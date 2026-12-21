import "server-only";

import { headers } from "next/headers";
import { after, connection } from "next/server";
import { Suspense } from "react";

import { config, type PostHog } from "@/lib/config";
import type { Priority, Status, Team, WorkRequest } from "@/lib/requests/model";
import { visitorId } from "@/lib/visitor";

/**
 * Every event and the properties it carries. Properties name records (ids)
 * and fixed choices, never text a person typed, so no event holds personal
 * data.
 */
export type Events = {
  request_form_viewed: Record<string, never>;
  request_submitted: RequestProperties & { channel: Channel };
  request_viewed: RequestProperties;
  /** Title, details, team or priority saved from the edit form. */
  request_edited: RequestProperties;
  request_status_changed: RequestProperties;
  /** As the request was when it was deleted. */
  request_deleted: RequestProperties;
  /** An investigation run from the request's page, and what it cost. */
  request_investigated: RequestProperties & { dollars: number };
  /** A recording read on the request's page: its length, and what it cost. */
  recording_attached: RequestProperties & { seconds: number; dollars: number };
  /** A recording that failed after model calls were paid for, so wasn't attached. */
  recording_failed: RequestProperties & { seconds: number; dollars: number };
};

/**
 * Where a request was filed from: the request form, a generated page (through
 * `POST /api/requests`), a message triaged by `POST /api/intake`, a call on
 * the voice line (`POST /api/voice`), a document WorkBot read (the
 * new-request page's upload or `POST /api/documents`), or one the
 * document-approval workflow filed from the inbox.
 */
export type Channel = "form" | "page" | "api" | "voice" | "document" | "inbox";

/**
 * What every event about one request carries, so each funnel step can be
 * broken down the same way.
 */
export type RequestProperties = {
  requestId: string;
  team: Team;
  priority: Priority;
  status: Status;
};

/** A request's event properties: its id and fixed choices, never its text. */
export function requestProperties(request: WorkRequest): RequestProperties {
  return {
    requestId: request.id,
    team: request.team,
    priority: request.priority,
    status: request.status,
  };
}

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
  const visitor = await visitorId();
  if (visitor) trackAs(visitor, event, properties);
}

/**
 * Sends an event as `track` does, for work no visitor's request runs, such
 * as an Inngest step: `distinctId` names what the event is about, such as
 * an inbox item, never a person.
 */
export function trackAs<E extends EventName>(
  distinctId: string,
  event: E,
  properties: Events[E],
): void {
  const posthog = config.posthog;
  if (!posthog) return;
  const timestamp = new Date().toISOString();
  after(() =>
    send(posthog, { event, visitor: distinctId, properties, timestamp }),
  );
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
