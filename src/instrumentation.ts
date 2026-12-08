import type { Instrumentation } from "next";

// Next.js calls this when a Server Component, Route Handler, or Server Action
// throws. The Node.js runtime is the only one posthog-node supports here.
export const onRequestError: Instrumentation.onRequestError = async (
  error,
  request,
  context,
) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  try {
    const { getPostHogClient } = await import("@/lib/posthog-server");
    const posthog = getPostHogClient();
    if (!posthog) return;

    posthog.captureException(error, {
      properties: {
        request_method: request.method,
        request_path: request.path.split("?")[0],
        route_path: context.routePath,
        route_type: context.routeType,
        router_kind: context.routerKind,
      },
    });
    await posthog.flush().catch(() => {});
  } catch {
    // Reporting an error must never cause another one.
  }
};
