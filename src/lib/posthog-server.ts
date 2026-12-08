import "server-only";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { PostHog } from "posthog-node";
import { config } from "@/lib/config";

let posthogClient: PostHog | null = null;
let hasWarnedMissingToken = false;

// Returns the shared server-side PostHog client, or null when no project token
// is configured. Route handlers are short-lived, so after capturing, call
// `await posthog?.flush().catch(() => {})`.
export function getPostHogClient(): PostHog | null {
  const token = config.posthogProjectToken;
  if (!token) {
    if (!hasWarnedMissingToken && config.environment !== "production") {
      hasWarnedMissingToken = true;
      console.warn(
        "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is configured",
      );
    }
    return null;
  }

  if (!posthogClient) {
    posthogClient = new PostHog(token, {
      host: config.posthogHost,
      flushAt: 1,
      flushInterval: 0,
      requestTimeout: 2000,
      fetchRetryCount: 0,
      enableExceptionAutocapture: true,
    });
  }

  return posthogClient;
}

// The app has no accounts, so a server event borrows the anonymous id (and
// session id) that posthog-js keeps in its cookie, which ties it to the same
// visitor's browser events. Without that cookie (for example a direct API
// call) the event is personless: a throwaway id and no person profile.
async function readBrowserIds(
  token: string,
): Promise<{ distinctId: string; sessionId?: string } | null> {
  try {
    const raw = (await cookies()).get(`ph_${token}_posthog`)?.value;
    if (!raw) return null;
    const parsed = JSON.parse(decodeURIComponent(raw)) as {
      distinct_id?: unknown;
      $sesid?: unknown;
    };
    if (typeof parsed.distinct_id !== "string" || !parsed.distinct_id) {
      return null;
    }
    const sessionId = Array.isArray(parsed.$sesid)
      ? parsed.$sesid[1]
      : undefined;
    return {
      distinctId: parsed.distinct_id,
      sessionId: typeof sessionId === "string" ? sessionId : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Records a server-side event and waits briefly for it to send. Never throws:
 * analytics must not fail the work that triggered it.
 */
export async function captureServerEvent(
  event: string,
  properties: Record<string, unknown> = {},
): Promise<void> {
  try {
    const posthog = getPostHogClient();
    const token = config.posthogProjectToken;
    if (!posthog || !token) return;

    const ids = await readBrowserIds(token);
    posthog.capture({
      distinctId: ids?.distinctId ?? randomUUID(),
      event,
      properties: {
        ...properties,
        ...(ids?.sessionId ? { $session_id: ids.sessionId } : {}),
        ...(ids ? {} : { $process_person_profile: false }),
      },
    });
    await posthog.flush().catch(() => {});
  } catch {
    // Analytics is best effort.
  }
}
