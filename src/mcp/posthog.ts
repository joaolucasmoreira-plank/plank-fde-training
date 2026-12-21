import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// This module is also run by Node directly, outside Next.js, from
// mcp/posthog.ts: import packages only, never `@/` paths.

/** Where and how the server reaches PostHog's API. */
export type PostHogApi = {
  /** The API host, such as https://us.posthog.com (not the i. one). */
  host: string;
  projectId: string;
  /** A personal API key with query:read and event_definition:read. */
  key: string;
  fetch?: typeof globalThis.fetch;
};

/** The most events `get-events` returns. */
export const MAX_EVENTS = 100;

/** The longest time window a tool looks back over: 7 days, in minutes. */
export const MAX_MINUTES = 7 * 24 * 60;

/**
 * The API host for an ingestion host: https://us.i.posthog.com, which the
 * app sends events to, becomes https://us.posthog.com. Without one, the US
 * region's.
 */
export function apiHost(ingestionHost?: string): string {
  if (!ingestionHost) return "https://us.posthog.com";
  const url = new URL(ingestionHost);
  url.hostname = url.hostname.replace(
    /^(\w+)\.i\.posthog\.com$/,
    "$1.posthog.com",
  );
  return url.origin;
}

/** An event's properties without PostHog's own, whose names start with `$`. */
export function ownProperties(
  properties: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(properties).filter(([name]) => !name.startsWith("$")),
  );
}

function result(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

function sentence(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function failure(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

/** The one thing said about an answer that isn't what PostHog's API promises. */
const notUnderstood = "PostHog's answer wasn't understood";

/** A query's answer: a list of rows. */
const queryAnswer = z.object({ results: z.array(z.array(z.unknown())) });

/** The event definitions' answer: a list, and a link to the next page. */
const definitionsAnswer = z.object({
  results: z.array(
    z.object({ name: z.string(), last_seen_at: z.string().nullable() }),
  ),
  next: z.string().nullish(),
});

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const minutes = (fallback: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(MAX_MINUTES)
    .default(fallback)
    .describe(`How many minutes back to look, up to ${MAX_MINUTES} (7 days).`);

const eventName = z
  .string()
  .min(1)
  .max(200)
  .describe("An event name, such as request_submitted.");

const visitor = z
  .string()
  .min(1)
  .max(200)
  .describe("A visitor id: the event's distinct_id, from the visitor cookie.");

/**
 * An MCP server that reads a PostHog project's events: the tools
 * `get-events`, `get-event-definitions` and `check-event-fired`. It only
 * reads, and it leaves out PostHog's own `$` properties and events.
 */
export function posthogServer(api: PostHogApi): McpServer {
  const server = new McpServer({ name: "workbot-posthog", version: "1.0.0" });
  const readOnly = { readOnlyHint: true, openWorldHint: true };
  const fetch = api.fetch ?? globalThis.fetch;
  const project = `${api.host}/api/projects/${encodeURIComponent(api.projectId)}`;

  async function request(path: string, init?: RequestInit): Promise<unknown> {
    const response = await fetch(`${project}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${api.key}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(20_000),
    });
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const detail =
        typeof body === "object" &&
        body !== null &&
        "detail" in body &&
        typeof body.detail === "string"
          ? `: ${body.detail}`
          : "";
      throw new Error(`PostHog answered ${response.status}${detail}`);
    }
    return body;
  }

  /** Checks an answer against its schema; never repeats the answer. */
  function understood<T extends z.ZodType>(schema: T, body: unknown) {
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new Error(notUnderstood);
    return parsed.data as z.infer<T>;
  }

  /**
   * Runs a HogQL query. Text goes in `values` and the query names it as
   * `{name}`, so nothing an agent sends ends up in the query itself.
   */
  async function hogql(
    query: string,
    values: Record<string, unknown>,
  ): Promise<unknown[][]> {
    const body = await request("/query/", {
      method: "POST",
      body: JSON.stringify({ query: { kind: "HogQLQuery", query, values } }),
    });
    return understood(queryAnswer, body).results;
  }

  /**
   * The `where` conditions for an event name, a visitor and a window. Without
   * a name, PostHog's own `$` events are left out, before any limit.
   */
  function conditionsFor(
    filters: { event?: string; visitor?: string; minutes: number },
    values: Record<string, unknown>,
  ): string {
    // `minutes` is a checked whole number, so it can go in the text.
    const conditions = [
      `timestamp > now() - toIntervalMinute(${filters.minutes})`,
    ];
    if (filters.event !== undefined) {
      conditions.push("event = {event}");
      values.event = filters.event;
    } else {
      conditions.push("not startsWith(event, '$')");
    }
    if (filters.visitor !== undefined) {
      conditions.push("distinct_id = {visitor}");
      values.visitor = filters.visitor;
    }
    return conditions.join(" and ");
  }

  server.registerTool(
    "get-events",
    {
      title: "Get events",
      description: `Lists the events PostHog captured, newest first: up to ${MAX_EVENTS}, with \`truncated: true\` when there were more. Filter by event name, visitor and how many minutes back to look. Without an event name, PostHog's own \`$\` events are left out. Each event has its id, name, visitor, timestamp and properties, without PostHog's own \`$\` properties.`,
      inputSchema: z.object({
        event: eventName.optional(),
        visitor: visitor.optional(),
        minutes: minutes(60),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_EVENTS)
          .default(50)
          .describe(`The most events to return, up to ${MAX_EVENTS}.`),
      }),
      annotations: readOnly,
    },
    async ({ event, visitor, minutes, limit }) => {
      try {
        const values: Record<string, unknown> = {};
        const where = conditionsFor({ event, visitor, minutes }, values);
        // One row past the limit says whether there were more.
        const rows = await hogql(
          `select uuid, event, distinct_id, timestamp, properties from events where ${where} order by timestamp desc limit ${limit + 1}`,
          values,
        );
        return result({
          events: rows
            .slice(0, limit)
            .map(([id, name, visitor, at, props]) => ({
              id,
              event: name,
              visitor,
              timestamp: at,
              properties: ownProperties(
                typeof props === "string"
                  ? JSON.parse(props)
                  : ((props ?? {}) as Record<string, unknown>),
              ),
            })),
          truncated: rows.length > limit,
        });
      } catch (error) {
        return failure(`Getting the events failed: ${messageOf(error)}`);
      }
    },
  );

  server.registerTool(
    "get-event-definitions",
    {
      title: "Get event definitions",
      description:
        "Lists the event names PostHog has seen in this project, with when each was last seen, most recent first: the first 200, with `truncated: true` when PostHog has more. PostHog's own `$` events are left out.",
      annotations: readOnly,
    },
    async () => {
      try {
        const body = understood(
          definitionsAnswer,
          await request(
            "/event_definitions/?event_type=event_custom&limit=200",
          ),
        );
        return result({
          definitions: body.results
            .filter(({ name }) => !name.startsWith("$"))
            .map(({ name, last_seen_at }) => ({
              name,
              lastSeenAt: last_seen_at,
            })),
          // PostHog links the next page when there are more definitions.
          truncated: Boolean(body.next),
        });
      } catch (error) {
        return failure(
          `Getting the event definitions failed: ${messageOf(error)}`,
        );
      }
    },
  );

  server.registerTool(
    "check-event-fired",
    {
      title: "Check an event fired",
      description:
        "Answers in one sentence whether PostHog captured an event in the last N minutes, how many times, and when last. Optionally only from one visitor.",
      inputSchema: z.object({
        event: eventName,
        minutes: minutes(10),
        visitor: visitor.optional(),
      }),
      annotations: readOnly,
    },
    async ({ event, minutes, visitor }) => {
      try {
        const values: Record<string, unknown> = {};
        const where = conditionsFor({ event, visitor, minutes }, values);
        const [[count, last] = [0, null]] = await hogql(
          `select count(), max(timestamp) from events where ${where}`,
          values,
        );
        const period = `in the last ${minutes === 1 ? "minute" : `${minutes} minutes`}`;
        const from = visitor === undefined ? "" : ` from visitor ${visitor}`;
        const times = Number(count);
        return sentence(
          times > 0
            ? `Yes: ${event} fired ${times === 1 ? "once" : `${times} times`}${from} ${period}, last at ${String(last)}.`
            : `No: ${event} didn't fire${from} ${period}.`,
        );
      } catch (error) {
        return failure(`Checking the event failed: ${messageOf(error)}`);
      }
    },
  );

  return server;
}
