import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiHost, MAX_EVENTS, ownProperties, posthogServer } from "./posthog";

const project = "https://us.posthog.com/api/projects/12345";
const visitorId = "0b9c5f0e-4c1a-4f3e-9a51-6f2d8e7b1c2d";

const fetch = vi.fn<typeof globalThis.fetch>();
let client: Client;

beforeEach(async () => {
  fetch.mockReset();
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await posthogServer({
    host: "https://us.posthog.com",
    projectId: "12345",
    key: "phx_test",
    fetch,
  }).connect(serverTransport);
  client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientTransport);
});

afterEach(async () => {
  await client.close();
});

type ToolResult = {
  content: { type: string; text?: string }[];
  isError?: boolean;
};

async function call(name: string, args: Record<string, unknown> = {}) {
  const response = (await client.callTool({
    name,
    arguments: args,
  })) as ToolResult;
  return {
    isError: response.isError ?? false,
    text: response.content[0]?.text ?? "",
  };
}

/** Calls a tool that should succeed and returns its parsed JSON. */
async function callJson(name: string, args: Record<string, unknown> = {}) {
  const { isError, text } = await call(name, args);
  expect(isError, text).toBe(false);
  return JSON.parse(text);
}

/** PostHog answers the next request with this JSON. */
function answer(body: unknown, status = 200) {
  fetch.mockResolvedValueOnce(Response.json(body, { status }));
}

/** The requests the server sent: URL, method, auth header and JSON body. */
function sent() {
  return fetch.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: init?.method ?? "GET",
    authorization: new Headers(init?.headers).get("authorization"),
    body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
  }));
}

const submitted = [
  "0190a5b2-0000-7000-8000-000000000001",
  "request_submitted",
  visitorId,
  "2026-12-08T18:00:00.000000Z",
  JSON.stringify({
    requestId: "6f1c1f0a-3d0e-4c8e-8f63-3a8b0c1d2e3f",
    team: "it",
    priority: "high",
    environment: "production",
    $process_person_profile: false,
    $geoip_disable: true,
    $lib: "web",
  }),
];

describe("the PostHog MCP server", () => {
  it("offers get-events, get-event-definitions and check-event-fired, all read-only", async () => {
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name).sort()).toEqual([
      "check-event-fired",
      "get-event-definitions",
      "get-events",
    ]);
    expect(tools.every(({ annotations }) => annotations?.readOnlyHint)).toBe(
      true,
    );
  });

  describe("get-events", () => {
    it("queries the last hour's events, newest first, with the personal key", async () => {
      answer({ results: [submitted] });

      const { events, truncated } = await callJson("get-events");

      expect(sent()).toEqual([
        {
          url: `${project}/query/`,
          method: "POST",
          authorization: "Bearer phx_test",
          body: {
            query: {
              kind: "HogQLQuery",
              query:
                "select uuid, event, distinct_id, timestamp, properties from events where timestamp > now() - toIntervalMinute(60) and not startsWith(event, '$') order by timestamp desc limit 51",
              values: {},
            },
          },
        },
      ]);
      expect(truncated).toBe(false);
      expect(events).toEqual([
        {
          id: submitted[0],
          event: "request_submitted",
          visitor: visitorId,
          timestamp: "2026-12-08T18:00:00.000000Z",
          properties: {
            requestId: "6f1c1f0a-3d0e-4c8e-8f63-3a8b0c1d2e3f",
            team: "it",
            priority: "high",
            environment: "production",
          },
        },
      ]);
    });

    it("filters by name, visitor and window, sending the text as values", async () => {
      answer({ results: [] });

      await callJson("get-events", {
        event: "request_viewed",
        visitor: "x' or 1=1 --",
        minutes: 10,
        limit: 5,
      });

      expect(sent()[0].body.query).toEqual({
        kind: "HogQLQuery",
        query:
          "select uuid, event, distinct_id, timestamp, properties from events where timestamp > now() - toIntervalMinute(10) and event = {event} and distinct_id = {visitor} order by timestamp desc limit 6",
        values: { event: "request_viewed", visitor: "x' or 1=1 --" },
      });
    });

    it("leaves out PostHog's own $ events only when no event is named", async () => {
      answer({ results: [] });
      answer({ results: [] });

      await callJson("get-events");
      await callJson("get-events", { event: "$pageview" });

      const [unnamed, named] = sent().map(({ body }) => body.query);
      expect(unnamed.query).toContain(
        "where timestamp > now() - toIntervalMinute(60) and not startsWith(event, '$') order by",
      );
      expect(named.query).not.toContain("startsWith");
      expect(named.values).toEqual({ event: "$pageview" });
    });

    it("says when there were more events than the limit", async () => {
      answer({ results: [submitted, submitted, submitted] });

      const { events, truncated } = await callJson("get-events", { limit: 2 });

      expect(events).toHaveLength(2);
      expect(truncated).toBe(true);
    });

    it(`refuses a limit over ${MAX_EVENTS} or a window over 7 days, and sends nothing`, async () => {
      expect(
        (await call("get-events", { limit: MAX_EVENTS + 1 })).isError,
      ).toBe(true);
      expect(
        (await call("get-events", { minutes: 7 * 24 * 60 + 1 })).isError,
      ).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    });

    it("reports PostHog's error, without the key", async () => {
      answer({ detail: "API key missing required scope 'query:read'" }, 403);

      const { isError, text } = await call("get-events");

      expect(isError).toBe(true);
      expect(text).toBe(
        "Getting the events failed: PostHog answered 403: API key missing required scope 'query:read'",
      );
      expect(text).not.toContain("phx_test");
    });
  });

  describe("get-event-definitions", () => {
    it("lists the project's own event names, saying when there were no more", async () => {
      answer({
        count: 3,
        results: [
          { name: "request_viewed", last_seen_at: "2026-12-08T18:01:00Z" },
          { name: "$pageview", last_seen_at: "2026-12-08T18:00:30Z" },
          { name: "request_form_viewed", last_seen_at: null },
        ],
      });

      const { definitions, truncated } = await callJson(
        "get-event-definitions",
      );

      expect(sent()).toEqual([
        {
          url: `${project}/event_definitions/?event_type=event_custom&limit=200`,
          method: "GET",
          authorization: "Bearer phx_test",
          body: undefined,
        },
      ]);
      expect(definitions).toEqual([
        { name: "request_viewed", lastSeenAt: "2026-12-08T18:01:00Z" },
        { name: "request_form_viewed", lastSeenAt: null },
      ]);
      expect(truncated).toBe(false);
    });

    it("says when PostHog has more definitions than the first 200", async () => {
      answer({
        count: 250,
        next: `${project}/event_definitions/?event_type=event_custom&limit=200&offset=200`,
        results: [{ name: "request_viewed", last_seen_at: null }],
      });

      const { truncated } = await callJson("get-event-definitions");

      expect(truncated).toBe(true);
    });
  });

  describe("check-event-fired", () => {
    it("says yes, how often and when last", async () => {
      answer({ results: [[3, "2026-12-08T18:02:00Z"]] });

      const { text } = await call("check-event-fired", {
        event: "request_submitted",
      });

      expect(sent()[0]).toMatchObject({
        url: `${project}/query/`,
        body: {
          query: {
            query:
              "select count(), max(timestamp) from events where timestamp > now() - toIntervalMinute(10) and event = {event}",
            values: { event: "request_submitted" },
          },
        },
      });
      expect(text).toBe(
        "Yes: request_submitted fired 3 times in the last 10 minutes, last at 2026-12-08T18:02:00Z.",
      );
    });

    it("says no, for one visitor", async () => {
      answer({ results: [[0, "1970-01-01T00:00:00Z"]] });

      const { text } = await call("check-event-fired", {
        event: "request_deleted",
        minutes: 1,
        visitor: visitorId,
      });

      expect(sent()[0].body.query.values).toEqual({
        event: "request_deleted",
        visitor: visitorId,
      });
      expect(text).toBe(
        `No: request_deleted didn't fire from visitor ${visitorId} in the last minute.`,
      );
    });

    it("needs an event name", async () => {
      expect((await call("check-event-fired")).isError).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    });
  });
  describe("an answer PostHog's tools can't read", () => {
    const calls = [
      ["get-events", {}],
      ["get-event-definitions", {}],
      ["check-event-fired", { event: "request_submitted" }],
    ] as const;
    const html = "<html><body>Bad gateway page</body></html>";

    it.each(calls)(
      "%s reports an answer without results as an error",
      async (name, args) => {
        answer({});

        const { isError, text } = await call(name, args);

        expect(isError).toBe(true);
        expect(text).toContain("PostHog's answer wasn't understood");
        expect(text).not.toMatch(/^No/);
        expect(text).not.toContain("phx_test");
      },
    );

    it.each(calls)(
      "%s reports an answer that isn't JSON as an error",
      async (name, args) => {
        fetch.mockResolvedValueOnce(new Response(html, { status: 200 }));

        const { isError, text } = await call(name, args);

        expect(isError).toBe(true);
        expect(text).toContain("PostHog's answer wasn't understood");
        expect(text).not.toContain("Bad gateway");
        expect(text).not.toContain("phx_test");
      },
    );

    it.each(calls)(
      "%s keeps the whole answer out of its error",
      async (name, args) => {
        answer({ results: "secret-body" });

        const { isError, text } = await call(name, args);

        expect(isError).toBe(true);
        expect(text).toContain("PostHog's answer wasn't understood");
        expect(text).not.toContain("secret-body");
      },
    );

    it("still reads an empty list as no events", async () => {
      answer({ results: [] });
      expect((await callJson("get-events")).events).toEqual([]);
      answer({ results: [] });
      expect((await callJson("get-event-definitions")).definitions).toEqual([]);
      answer({ results: [] });
      const { isError, text } = await call("check-event-fired", {
        event: "request_submitted",
      });
      expect(isError).toBe(false);
      expect(text).toMatch(/^No: /);
    });
  });
});

describe("apiHost", () => {
  it.each([
    [undefined, "https://us.posthog.com"],
    ["https://us.i.posthog.com", "https://us.posthog.com"],
    ["https://eu.i.posthog.com/", "https://eu.posthog.com"],
    ["https://posthog.example.com", "https://posthog.example.com"],
  ])("turns %s into %s", (host, api) => {
    expect(apiHost(host)).toBe(api);
  });
});

describe("ownProperties", () => {
  it("leaves out PostHog's $ properties", () => {
    expect(
      ownProperties({ team: "it", $lib: "web", environment: "preview" }),
    ).toEqual({ team: "it", environment: "preview" });
  });
});
