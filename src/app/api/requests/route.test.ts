import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { currentUser, type User } from "@/lib/auth";
import { asOwner } from "@/lib/test-database";
import { takeRateLimit } from "@/lib/rate-limit";
import { createRequest, listRequests } from "@/lib/requests/store";

import { GET, POST } from "./route";
import {
  GetRequestsResponse,
  InvalidRequestResponse,
  PostRequestsResponse,
  RejectedRequestResponse,
  TooManyRequestsResponse,
  UnauthorizedRequestsResponse,
  UnavailableRequestsResponse,
} from "./types";

// Signed in unless a test says otherwise; src/lib/auth.test.ts tests the check.
vi.mock("@/lib/auth", () => ({ currentUser: vi.fn() }));
const ana: User = {
  email: "ana@example.com",
  name: "Ana",
  level: "agent",
};

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => {}),
}));

// The real store runs on the in-memory database; a test can make it fail.
vi.mock("@/lib/requests/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/requests/store")>();
  return {
    ...actual,
    createRequest: vi.fn(actual.createRequest),
    listRequests: vi.fn(actual.listRequests),
  };
});

const track = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  track,
}));

// The real limiter runs on the in-memory database; a test can make it fail.
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, takeRateLimit: vi.fn(actual.takeRateLimit) };
});

const url = "http://localhost/api/requests";

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

const valid = {
  title: " Badge printer out of labels ",
  details: "The printer at reception reports a feed error.",
  team: "it",
  priority: "high",
};

beforeEach(async () => {
  await asOwner("truncate requests cascade");
  await asOwner("truncate rate_limits");
  vi.mocked(currentUser).mockResolvedValue(ana);
  track.mockClear();
});

describe("/api/requests", () => {
  describe("signed out", () => {
    beforeEach(() => {
      vi.mocked(currentUser).mockResolvedValue(null);
    });

    it("GET answers 401 and lists nothing", async () => {
      await createRequest({ ...valid, title: "Private" });

      const response = await GET(new Request(url));

      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await response.json();
      expect(UnauthorizedRequestsResponse.parse(body)).toEqual({
        error: "Sign in first",
      });
      expect(JSON.stringify(body)).not.toContain("Private");
    });

    it("POST answers 401 and saves nothing", async () => {
      const response = await post(valid);

      expect(response.status).toBe(401);
      expect(UnauthorizedRequestsResponse.parse(await response.json())).toEqual(
        { error: "Sign in first" },
      );
      expect(await listRequests()).toEqual([]);
    });
  });

  it("POST saves a valid request and answers 201 with it", async () => {
    const response = await post(valid);

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { request } = PostRequestsResponse.parse(await response.json());
    expect(request).toMatchObject({
      title: "Badge printer out of labels",
      details: valid.details,
      team: "it",
      priority: "high",
      status: "open",
    });
  });

  it("POST tracks the new request by its id, team and priority, never its text", async () => {
    const { request } = PostRequestsResponse.parse(
      await (await post(valid)).json(),
    );

    expect(track.mock.calls).toEqual([
      [
        "request_submitted",
        {
          requestId: request.id,
          team: "it",
          priority: "high",
          status: "open",
          channel: "page",
        },
      ],
    ]);
  });

  it("POST tracks nothing when it files nothing", async () => {
    await post({ title: "" });
    vi.mocked(currentUser).mockResolvedValueOnce(null);
    await post(valid);

    expect(track).not.toHaveBeenCalled();
  });

  it("POST defaults the team and priority and ignores extra fields", async () => {
    const response = await post({
      title: "Refund for order 4411",
      details: "Charged twice.",
      status: "done",
      id: "forged",
    });

    expect(response.status).toBe(201);
    const { request } = PostRequestsResponse.parse(await response.json());
    expect(request).toMatchObject({
      team: "operations",
      priority: "normal",
      status: "open",
    });
    expect(request.id).not.toBe("forged");
  });

  it("GET returns every request, newest first", async () => {
    await post({ ...valid, title: "First" });
    await post({ ...valid, title: "Second" });

    const response = await GET(new Request(`${url}?page=2`));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { requests } = GetRequestsResponse.parse(await response.json());
    expect(requests.map((request) => request.title)).toEqual([
      "Second",
      "First",
    ]);
  });

  it("GET returns an empty list when there are no requests", async () => {
    const response = await GET(new Request(url));

    expect(GetRequestsResponse.parse(await response.json())).toEqual({
      requests: [],
    });
  });

  it("POST answers 400 naming each bad field, and saves nothing", async () => {
    const response = await post({ title: "  ", team: "marketing" });

    expect(response.status).toBe(400);
    const body = InvalidRequestResponse.parse(await response.json());
    expect(body.error).toBe("Invalid request");
    expect(body.issues).toEqual([
      { path: ["title"], message: "Enter a title." },
      { path: ["details"], message: "Describe what you need." },
      { path: ["team"], message: "Choose a team." },
    ]);
    expect(Object.keys(body.issues[0])).toEqual(["path", "message"]);

    const list = await GET(new Request(url));
    expect(GetRequestsResponse.parse(await list.json()).requests).toEqual([]);
  });

  it("POST answers 400 to a null character, which Postgres can't store, and saves nothing", async () => {
    const response = await post({ ...valid, title: "Badge\u0000printer" });

    expect(response.status).toBe(400);
    const body = InvalidRequestResponse.parse(await response.json());
    expect(body.issues).toEqual([
      { path: ["title"], message: "Remove the null character." },
    ]);

    const list = await GET(new Request(url));
    expect(GetRequestsResponse.parse(await list.json()).requests).toEqual([]);
  });

  it("POST answers 400 to malformed JSON", async () => {
    const response = await post("{");

    expect(response.status).toBe(400);
    const body = InvalidRequestResponse.parse(await response.json());
    expect(body.issues).toEqual([
      { path: [], message: "Body must be valid JSON" },
    ]);
  });

  it("POST answers 400 to a body that isn't an object", async () => {
    const response = await post("null");

    expect(response.status).toBe(400);
    InvalidRequestResponse.parse(await response.json());
  });

  it("POST answers 415 unless the body is sent as JSON", async () => {
    const response = await post(valid, { "Content-Type": "text/plain" });

    expect(response.status).toBe(415);
    expect(RejectedRequestResponse.parse(await response.json())).toEqual({
      error: "Content-Type must be application/json",
    });
  });

  it("POST accepts a JSON content type with a charset", async () => {
    const response = await post(valid, {
      "Content-Type": "application/json; charset=utf-8",
    });

    expect(response.status).toBe(201);
  });

  it("POST answers 413 to a body over 16 KB", async () => {
    const response = await post({ ...valid, details: "a".repeat(17_000) });

    expect(response.status).toBe(413);
    expect(RejectedRequestResponse.parse(await response.json())).toEqual({
      error: "Body is too large",
    });
  });

  describe("rate limit", () => {
    it("POST answers 429 after 10 requests in 10 minutes, and saves nothing more", async () => {
      for (let i = 0; i < 10; i++) {
        expect((await post(valid)).status).toBe(201);
      }

      const response = await post({ ...valid, title: "The eleventh" });

      expect(response.status).toBe(429);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const retryAfter = Number(response.headers.get("retry-after"));
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(600);
      expect(TooManyRequestsResponse.parse(await response.json())).toEqual({
        error: "Too many requests",
      });
      const saved = await listRequests();
      expect(saved).toHaveLength(10);
      expect(saved.map((request) => request.title)).not.toContain(
        "The eleventh",
      );
    });

    it("counts each person apart", async () => {
      for (let i = 0; i < 10; i++) await post(valid);

      vi.mocked(currentUser).mockResolvedValue({
        ...ana,
        email: "bruno@example.com",
      });

      expect((await post(valid)).status).toBe(201);
    });

    it("doesn't count invalid or signed-out attempts", async () => {
      for (let i = 0; i < 10; i++) await post({ title: "" });
      vi.mocked(currentUser).mockResolvedValue(null);
      for (let i = 0; i < 10; i++) await post(valid);
      vi.mocked(currentUser).mockResolvedValue(ana);

      expect((await post(valid)).status).toBe(201);
    });
  });

  describe("when the database doesn't answer", () => {
    const down = Object.assign(
      new Error("connect ECONNREFUSED 10.0.0.5:5432"),
      { code: "ECONNREFUSED" },
    );

    beforeEach(() => {
      vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
      vi.mocked(console.error).mockRestore();
    });

    it("GET answers 503 without saying why, and logs the reason", async () => {
      vi.mocked(listRequests).mockRejectedValueOnce(down);

      const response = await GET(new Request(url));

      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(UnavailableRequestsResponse.parse(await response.json())).toEqual({
        error: "The database didn't answer",
      });
      expect(console.error).toHaveBeenCalledWith(
        "The requests API couldn't reach the database:",
        down.message,
      );
    });

    it("POST answers 503 to a valid request without saying why", async () => {
      vi.mocked(createRequest).mockRejectedValueOnce(down);

      const response = await post(valid);

      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await response.json();
      expect(UnavailableRequestsResponse.parse(body)).toEqual({
        error: "The database didn't answer",
      });
      expect(JSON.stringify(body)).not.toContain("10.0.0.5");
      expect(console.error).toHaveBeenCalledWith(
        "The requests API couldn't reach the database:",
        down.message,
      );
    });

    it("POST answers 503 when the rate limit can't be checked, and saves nothing", async () => {
      vi.mocked(takeRateLimit).mockRejectedValueOnce(down);

      const response = await post(valid);

      expect(response.status).toBe(503);
      expect(UnavailableRequestsResponse.parse(await response.json())).toEqual({
        error: "The database didn't answer",
      });
      expect(await listRequests()).toEqual([]);
    });

    it("logs each address a refused connection to localhost tried", async () => {
      const refused = (address: string) =>
        Object.assign(new Error(`connect ECONNREFUSED ${address}`), {
          code: "ECONNREFUSED",
        });
      vi.mocked(listRequests).mockRejectedValueOnce(
        new AggregateError([refused("::1:5432"), refused("127.0.0.1:5432")]),
      );

      const response = await GET(new Request(url));

      expect(response.status).toBe(503);
      expect(console.error).toHaveBeenCalledWith(
        "The requests API couldn't reach the database:",
        "connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432",
      );
    });

    it("rethrows an error from a database that answered, so Next.js answers 500, not 503", async () => {
      const missingColumn = Object.assign(
        new Error('column "team" does not exist'),
        { severity: "ERROR", code: "42703" },
      );
      vi.mocked(createRequest).mockRejectedValueOnce(missingColumn);

      await expect(post(valid)).rejects.toBe(missingColumn);
      expect(console.error).not.toHaveBeenCalled();
    });

    it("rethrows a stored row the schema refuses, so Next.js answers 500, not 503", async () => {
      const badRow = new z.ZodError([]);
      vi.mocked(listRequests).mockRejectedValueOnce(badRow);

      await expect(GET(new Request(url))).rejects.toBe(badRow);
      expect(console.error).not.toHaveBeenCalled();
    });

    it("POST still answers 400 to invalid input, without touching the database", async () => {
      vi.mocked(createRequest).mockClear();

      const response = await post({ title: "" });

      expect(response.status).toBe(400);
      expect(createRequest).not.toHaveBeenCalled();
    });
  });
});
