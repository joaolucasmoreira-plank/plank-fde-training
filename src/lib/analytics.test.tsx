import { renderToReadableStream } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const visitorId = "0b9c5f0e-4c1a-4f3e-9a51-6f2d8e7b1c2d";

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }));
const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => request.headers,
  cookies: async () => ({
    get: (name: string) =>
      name === "visitor" && cookie.value !== undefined
        ? { name, value: cookie.value }
        : undefined,
  }),
}));

// Runs nothing until the test says the response is done.
const scheduled = vi.hoisted(() => [] as (() => Promise<void>)[]);
const connection = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("next/server", () => ({
  after: (task: () => Promise<void>) => scheduled.push(task),
  connection,
}));

const fetch = vi.fn<typeof globalThis.fetch>();

async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  return import("./analytics");
}

async function render(element: React.ReactElement) {
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return new Response(stream).text();
}

async function finishResponse() {
  await Promise.all(scheduled.splice(0).map((task) => task()));
}

function sent() {
  return fetch.mock.calls.map(([url, init]) => ({
    url,
    body: JSON.parse(String(init?.body)),
  }));
}

beforeEach(() => {
  cookie.value = visitorId;
  request.headers = new Headers();
  connection.mockClear();
  scheduled.length = 0;
  fetch.mockReset().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetch);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const submitted = {
  requestId: "6f1c1f0a-3d0e-4c8e-8f63-3a8b0c1d2e3f",
  team: "it",
  priority: "high",
  status: "open",
  channel: "form",
} as const;

describe("track", () => {
  it("posts the event to PostHog once the response is done", async () => {
    const { track } = await load({ POSTHOG_KEY: "phc_test" });

    await track("request_submitted", submitted);
    expect(fetch).not.toHaveBeenCalled();
    await finishResponse();

    expect(sent()).toEqual([
      {
        url: "https://us.i.posthog.com/i/v0/e/",
        body: {
          api_key: "phc_test",
          event: "request_submitted",
          distinct_id: visitorId,
          timestamp: expect.any(String),
          properties: {
            ...submitted,
            environment: "development",
            $process_person_profile: false,
            $geoip_disable: true,
          },
        },
      },
    ]);
  });

  it("says which environment sent the event", async () => {
    const { track } = await load({
      POSTHOG_KEY: "phc_test",
      VERCEL_ENV: "preview",
    });

    await track("request_submitted", submitted);
    await finishResponse();

    expect(sent()[0].body.properties.environment).toBe("preview");
  });

  it("sends to POSTHOG_HOST", async () => {
    const { track } = await load({
      POSTHOG_KEY: "phc_test",
      POSTHOG_HOST: "https://eu.i.posthog.com",
    });

    await track("request_submitted", submitted);
    await finishResponse();

    expect(sent()[0].url).toBe("https://eu.i.posthog.com/i/v0/e/");
  });

  it("does nothing without POSTHOG_KEY", async () => {
    const { track } = await load({ POSTHOG_KEY: "" });

    await track("request_submitted", submitted);
    await finishResponse();

    expect(scheduled).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([undefined, "jane@example.com"])(
    "does nothing without a visitor id (%s)",
    async (value) => {
      cookie.value = value;
      const { track } = await load({ POSTHOG_KEY: "phc_test" });

      await track("request_submitted", submitted);
      await finishResponse();

      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("logs a failure and never throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { track } = await load({ POSTHOG_KEY: "phc_test" });

    fetch.mockRejectedValueOnce(new Error("offline"));
    await track("request_submitted", submitted);
    fetch.mockResolvedValueOnce(new Response("no", { status: 401 }));
    await track("request_submitted", submitted);
    await finishResponse();

    expect(error.mock.calls.map(([message]) => message)).toEqual([
      "Sending the request_submitted event to PostHog failed: offline",
      "PostHog refused the request_submitted event: 401",
    ]);
  });
});

describe("Track", () => {
  it("sends the event when it renders, and shows nothing", async () => {
    const { Track } = await load({ POSTHOG_KEY: "phc_test" });

    const html = await render(
      <Track event="request_form_viewed" properties={{}} />,
    );
    await finishResponse();

    expect(html).toBe("<!--$--><!--/$-->");
    expect(sent()).toEqual([
      expect.objectContaining({
        body: expect.objectContaining({
          event: "request_form_viewed",
          distinct_id: visitorId,
        }),
      }),
    ]);
  });

  it("waits for a real request, so a prefetch sends nothing", async () => {
    const { Track } = await load({ POSTHOG_KEY: "phc_test" });

    await render(<Track event="request_form_viewed" properties={{}} />);

    expect(connection).toHaveBeenCalledOnce();
  });

  it.each<Record<string, string>>([
    { "next-action": "abc123" },
    { "content-type": "multipart/form-data; boundary=x" },
    { "content-type": "application/x-www-form-urlencoded" },
  ])(
    "sends nothing when a Server Action re-renders the page (%o)",
    async (h) => {
      request.headers = new Headers(h);
      const { Track } = await load({ POSTHOG_KEY: "phc_test" });

      await render(<Track event="request_form_viewed" properties={{}} />);
      await finishResponse();

      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
