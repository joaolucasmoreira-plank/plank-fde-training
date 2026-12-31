import { MockLanguageModelV4 } from "ai/test";
import { after } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { currentUser, type User } from "@/lib/auth";
import { canRun } from "@/lib/routing";
import type { Task } from "@/lib/settings";
import { query } from "@/lib/db";
import { addService } from "@/lib/services";
import { asOwner } from "@/lib/test-database";
import { maxMessageLength } from "@/lib/intake";
import { requestCreationLimit, takeRateLimit } from "@/lib/rate-limit";
import { createRequest, listRequests } from "@/lib/requests/store";
import { traced, withTrace } from "@/lib/tracing";

import { POST } from "./route";
import {
  BadTriageIntakeResponse,
  InvalidIntakeResponse,
  PostIntakeResponse,
  RejectedIntakeResponse,
  TooManyIntakeResponse,
  UnauthorizedIntakeResponse,
  UnavailableIntakeResponse,
} from "./types";

// Signed in unless a test says otherwise; src/lib/auth.test.ts tests the check.
vi.mock("@/lib/auth", () => ({ currentUser: vi.fn() }));
const ana: User = {
  email: "ana@example.com",
  name: "Ana",
  level: "agent",
};

// The small model is a fake a test sets; src/lib/intake.live.test.ts calls the real one.
const small = vi.hoisted(() => ({
  model: undefined as unknown,
  tasks: [] as Task[],
}));
vi.mock("@/lib/routing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/routing")>()),
  canRun: vi.fn(() => true),
  modelFor: (task: Task) => {
    small.tasks.push(task);
    return small.model;
  },
}));

// The real store and limiter run on the in-memory database; a test can make them fail.
vi.mock("@/lib/requests/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/requests/store")>();
  return { ...actual, createRequest: vi.fn(actual.createRequest) };
});
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, takeRateLimit: vi.fn(actual.takeRateLimit) };
});

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/tracing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tracing")>();
  return { ...actual, withTrace: vi.fn(actual.withTrace) };
});

const track = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  track,
}));

const message = [
  "Hi there,",
  "the Zebra printer at reception has run out of 4x6 labels and visitors cannot get badges. Can someone sort it today?",
  "Thanks, Dana",
].join("\n\n");

const triaged = {
  title: "Restock 4x6 labels for the reception Zebra printer",
  details:
    "The Zebra printer at reception has run out of 4x6 labels and visitors cannot get badges. Can someone sort it today?",
  team: "operations",
  priority: "high",
};

/** A fake model that answers with the given JSON, and counts its calls. */
function fakeModel(json: unknown) {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text: JSON.stringify(json) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: {
          total: 10,
          noCache: 10,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      },
      warnings: [],
    },
  });
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/intake", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

const down = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), {
  code: "ECONNREFUSED",
});

let model: MockLanguageModelV4;

beforeEach(async () => {
  await asOwner("truncate requests cascade");
  await asOwner("truncate rate_limits");
  vi.mocked(currentUser).mockResolvedValue(ana);
  vi.mocked(canRun).mockReturnValue(true);
  model = fakeModel(triaged);
  small.model = model;
  small.tasks = [];
  track.mockClear();
  vi.mocked(withTrace).mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.mocked(console.error).mockRestore();
});

describe("POST /api/intake", () => {
  it("holds the trace open until it is saved, so a cancelled call keeps its trace", async () => {
    await post({ message });

    expect(vi.mocked(withTrace).mock.calls[0]?.[0]).toMatchObject({
      keepAlive: after,
    });
  });

  it("answers 201 with the request the message became, on the small model", async () => {
    const response = await post({ message });

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { request } = PostIntakeResponse.parse(await response.json());
    expect(request).toMatchObject({ ...triaged, status: "open" });
    expect(await listRequests()).toEqual([request]);
    expect(small.tasks).toEqual(["triage"]);
  });

  it("charges its model calls to the caller", async () => {
    await asOwner("truncate traces");
    small.model = traced(model);

    await post({ message });

    expect(
      await query("select person, name, prompt from traces order by seq"),
    ).toEqual([
      { person: "ana@example.com", name: "intake", prompt: "workbot/intake@2" },
    ]);
  });

  it("charges a service's calls to it and who it names, and counts them as its own", async () => {
    await asOwner("truncate traces", "truncate services cascade");
    small.model = traced(model);
    const service = { name: "Intake", level: "agent" as const };
    const Authorization = `Bearer ${await addService(service, 7, "terminal")}`;

    for (const email of ["bo@example.com", "eve@example.com"]) {
      await post({ message }, { Authorization, "X-WorkBot-User": email });
    }

    expect(await query("select person from traces order by seq")).toEqual([
      { person: "service:Intake - bo@example.com" },
      { person: "service:Intake - eve@example.com" },
    ]);
    expect(await query("select key, count from rate_limits")).toEqual([
      { key: expect.stringContaining("service:intake"), count: 2 },
    ]);
  });

  it("tracks request_submitted with channel api, never the text", async () => {
    const { request } = PostIntakeResponse.parse(
      await (await post({ message })).json(),
    );

    expect(track.mock.calls).toEqual([
      [
        "request_submitted",
        {
          requestId: request.id,
          team: "operations",
          priority: "high",
          status: "open",
          channel: "api",
        },
      ],
    ]);
  });

  it("answers 401 without sign-in, before reading the body or calling the model", async () => {
    vi.mocked(currentUser).mockResolvedValue(null);

    const response = await post("not json");

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(UnauthorizedIntakeResponse.parse(await response.json())).toEqual({
      error: "Sign in first",
    });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("answers 503 without a model key", async () => {
    vi.mocked(canRun).mockReturnValue(false);

    const response = await post({ message });

    expect(response.status).toBe(503);
    expect(UnavailableIntakeResponse.parse(await response.json())).toEqual({
      error: "The model isn't available",
    });
  });

  it.each([
    ["too short", "Hi, help"],
    ["only spaces around a short one", "   help!   "],
    ["too long", "a".repeat(maxMessageLength + 1)],
  ])(
    "answers 400 to a message %s, without calling the model",
    async (_, text) => {
      const response = await post({ message: text });

      expect(response.status).toBe(400);
      const body = InvalidIntakeResponse.parse(await response.json());
      expect(body.issues).toEqual([
        {
          path: ["message"],
          message: "Write the message in 10 to 10,000 characters.",
        },
      ]);
      expect(model.doGenerateCalls).toHaveLength(0);
    },
  );

  it("takes a message of exactly 10,000 characters", async () => {
    expect((await post({ message: "a".repeat(maxMessageLength) })).status).toBe(
      201,
    );
  });

  it("answers 400 without a message", async () => {
    const response = await post({});

    expect(response.status).toBe(400);
    expect(InvalidIntakeResponse.parse(await response.json()).issues).toEqual([
      { path: ["message"], message: "Write the message." },
    ]);
  });

  it("answers 415 without a JSON content type", async () => {
    const response = await post({ message }, { "Content-Type": "text/plain" });

    expect(response.status).toBe(415);
    RejectedIntakeResponse.parse(await response.json());
  });

  it("answers 413 to a body over its limit", async () => {
    const response = await post({ message: "a".repeat(70 * 1024) });

    expect(response.status).toBe(413);
    RejectedIntakeResponse.parse(await response.json());
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("answers 502 and files nothing when the triage isn't a valid request", async () => {
    small.model = fakeModel({ ...triaged, title: "Labels ".repeat(20) });

    const response = await post({ message });

    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(BadTriageIntakeResponse.parse(await response.json())).toEqual({
      error: "The model's triage wasn't a valid request",
    });
    expect(await listRequests()).toEqual([]);
    expect(track).not.toHaveBeenCalled();
  });

  it("answers 503 and files nothing when the model doesn't answer", async () => {
    small.model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("Overloaded");
      },
    });

    const response = await post({ message });

    expect(response.status).toBe(503);
    expect(UnavailableIntakeResponse.parse(await response.json())).toEqual({
      error: "The model didn't answer",
    });
    expect(await listRequests()).toEqual([]);
  });

  it("shares the request-creation limit with the form, and answers 429 past it", async () => {
    // As if the form had filed up to the limit.
    for (let i = 0; i < requestCreationLimit.limit; i++) {
      await takeRateLimit(requestCreationLimit, ana.email);
    }

    const response = await post({ message });

    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(TooManyIntakeResponse.parse(await response.json())).toEqual({
      error: "Too many requests",
    });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("answers 503 when the rate limit can't be checked, without calling the model", async () => {
    vi.mocked(takeRateLimit).mockRejectedValueOnce(down);

    const response = await post({ message });

    expect(response.status).toBe(503);
    const body = await response.json();
    expect(UnavailableIntakeResponse.parse(body)).toEqual({
      error: "The database didn't answer",
    });
    expect(JSON.stringify(body)).not.toContain("10.0.0.5");
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("answers 503 when the request can't be saved", async () => {
    vi.mocked(createRequest).mockRejectedValueOnce(down);

    const response = await post({ message });

    expect(response.status).toBe(503);
    expect(UnavailableIntakeResponse.parse(await response.json())).toEqual({
      error: "The database didn't answer",
    });
    expect(console.error).toHaveBeenCalledWith(
      "The intake API couldn't reach the database:",
      down.message,
    );
  });
});
