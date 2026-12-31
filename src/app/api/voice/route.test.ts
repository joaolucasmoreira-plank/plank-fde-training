import { MockLanguageModelV4 } from "ai/test";
import { after } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { currentUser, type User } from "@/lib/auth";
import { withTrace } from "@/lib/tracing";
import { canRun } from "@/lib/routing";
import type { Task } from "@/lib/settings";
import { asOwner } from "@/lib/test-database";
import {
  chatReplyLimit,
  requestCreationLimit,
  takeRateLimit,
} from "@/lib/rate-limit";
import { createRequest, listRequests } from "@/lib/requests/store";

import { POST } from "./route";
import {
  BadAnswerVoiceResponse,
  InvalidVoiceResponse,
  maxTurnLength,
  maxTurns,
  PostVoiceResponse,
  RejectedVoiceResponse,
  TooManyVoiceResponse,
  UnauthorizedVoiceResponse,
  UnavailableVoiceResponse,
} from "./types";

// Signed in unless a test says otherwise; src/lib/auth.test.ts tests the check.
vi.mock("@/lib/auth", () => ({ currentUser: vi.fn() }));
const ana: User = {
  email: "ana@example.com",
  name: "Ana",
  level: "agent",
};

// The small model is a fake a test sets; src/lib/voice.live.test.ts calls the real one.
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

const report = {
  speaker: "caller",
  text: "The badge printer at reception is out of labels.",
} as const;
const question = {
  speaker: "workbot",
  text: "Are visitors waiting for badges right now?",
} as const;
const answer = {
  speaker: "caller",
  text: "Yes, there's a queue, we need it sorted today.",
} as const;

const triaged = {
  title: "Restock labels for the reception badge printer",
  details:
    "The badge printer at reception is out of labels and visitors are queueing for badges. It needs sorting today.",
  team: "operations",
  priority: "high",
};

/** A model that answers each call with the next of `replies`, as JSON. */
function scriptedModel(...replies: unknown[]) {
  const queue = [...replies];
  return new MockLanguageModelV4({
    doGenerate: async () => {
      if (!queue.length) throw new Error("The script has no more replies.");
      return {
        content: [{ type: "text", text: JSON.stringify(queue.shift()) }],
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
      };
    },
  });
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/voice", {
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

/** Sets the replies the small model gives, in order. */
function script(...replies: unknown[]) {
  model = scriptedModel(...replies);
  small.model = model;
}

beforeEach(async () => {
  await asOwner("truncate requests cascade");
  await asOwner("truncate rate_limits");
  vi.mocked(currentUser).mockResolvedValue(ana);
  vi.mocked(canRun).mockReturnValue(true);
  script({ say: question.text, done: false });
  small.tasks = [];
  track.mockClear();
  vi.mocked(withTrace).mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.mocked(console.error).mockRestore();
});

describe("POST /api/voice", () => {
  it("holds the trace open until it is saved, so a cancelled call keeps its trace", async () => {
    await post({ turns: [report] });

    expect(vi.mocked(withTrace).mock.calls[0]?.[0]).toMatchObject({
      keepAlive: after,
    });
  });

  it("answers 200 with WorkBot's question, on the small model, filing nothing", async () => {
    const response = await post({ turns: [report] });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(PostVoiceResponse.parse(await response.json())).toEqual({
      say: question.text,
      request: null,
    });
    expect(small.tasks).toEqual(["triage"]);
    expect(await listRequests()).toEqual([]);
    expect(track).not.toHaveBeenCalled();
  });

  it("answers 201 with the filed request and a line that names its team and title", async () => {
    script({ say: "Thanks, I'll get that sorted.", done: true }, triaged);

    const response = await post({ turns: [report, question, answer] });

    expect(response.status).toBe(201);
    const body = PostVoiceResponse.parse(await response.json());
    expect(body.say).toBe(
      `Thanks, I'll get that sorted. It's with the Operations team as "${triaged.title}".`,
    );
    expect(body.request).toMatchObject({ ...triaged, status: "open" });
    expect(await listRequests()).toHaveLength(1);
  });

  it("tracks request_submitted with channel voice, never the text", async () => {
    script({ say: "Thanks.", done: true }, triaged);

    const { request } = PostVoiceResponse.parse(
      await (await post({ turns: [report] })).json(),
    );

    expect(track.mock.calls).toEqual([
      [
        "request_submitted",
        {
          requestId: request!.id,
          team: "operations",
          priority: "high",
          status: "open",
          channel: "voice",
        },
      ],
    ]);
  });

  it("answers 401 without sign-in, before reading the body or calling the model", async () => {
    vi.mocked(currentUser).mockResolvedValue(null);

    const response = await post("not json");

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(UnauthorizedVoiceResponse.parse(await response.json())).toEqual({
      error: "Sign in first",
    });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("answers 503 without a model key", async () => {
    vi.mocked(canRun).mockReturnValue(false);

    const response = await post({ turns: [report] });

    expect(response.status).toBe(503);
    expect(UnavailableVoiceResponse.parse(await response.json())).toEqual({
      error: "The model isn't available",
    });
  });

  it.each([
    ["no turns", { turns: [] }, ["turns"]],
    [
      "a blank turn",
      { turns: [{ speaker: "caller", text: "  " }] },
      ["turns", 0, "text"],
    ],
    [
      "a turn over its limit",
      { turns: [{ speaker: "caller", text: "a".repeat(maxTurnLength + 1) }] },
      ["turns", 0, "text"],
    ],
    [
      "too many turns",
      { turns: Array.from({ length: maxTurns + 1 }, () => report) },
      ["turns"],
    ],
    ["a last turn that's WorkBot's", { turns: [report, question] }, ["turns"]],
    [
      "an unknown speaker",
      { turns: [{ speaker: "agent", text: "Hi" }] },
      ["turns", 0, "speaker"],
    ],
  ])(
    "answers 400 to %s, without calling the model or counting it",
    async (_, body, path) => {
      const response = await post(body);

      expect(response.status).toBe(400);
      const { issues } = InvalidVoiceResponse.parse(await response.json());
      expect(issues.map((issue) => issue.path)).toContainEqual(path);
      expect(model.doGenerateCalls).toHaveLength(0);
      expect(takeRateLimit).not.toHaveBeenCalled();
    },
  );

  it("takes 10 turns of 1,000 characters", async () => {
    const long = "a".repeat(maxTurnLength);
    const turns = Array.from({ length: maxTurns }, (_, i) => ({
      speaker: i % 2 ? "workbot" : "caller",
      text: long,
    })).reverse();

    expect((await post({ turns })).status).not.toBe(400);
  });

  it("answers 415 without a JSON content type", async () => {
    const response = await post(
      { turns: [report] },
      { "Content-Type": "text/plain" },
    );

    expect(response.status).toBe(415);
    RejectedVoiceResponse.parse(await response.json());
  });

  it("answers 413 to a body over its limit", async () => {
    const response = await post({
      turns: [report],
      padding: "a".repeat(70_000),
    });

    expect(response.status).toBe(413);
    RejectedVoiceResponse.parse(await response.json());
  });

  it("answers 429 past the chat reply limit, without calling the model", async () => {
    for (let i = 0; i < chatReplyLimit.limit; i++) {
      await takeRateLimit(chatReplyLimit, ana.email);
    }

    const response = await post({ turns: [report] });

    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(TooManyVoiceResponse.parse(await response.json())).toEqual({
      error: "Too many requests",
    });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("shares the request-creation limit with the form, and answers 429 at filing past it", async () => {
    for (let i = 0; i < requestCreationLimit.limit; i++) {
      await takeRateLimit(requestCreationLimit, ana.email);
    }
    script({ say: "Thanks.", done: true }, triaged);

    const response = await post({ turns: [report] });

    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    // The line was asked for; the triage never was.
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(await listRequests()).toEqual([]);
  });

  it("asks only the chat reply limit for a question", async () => {
    await post({ turns: [report] });

    expect(vi.mocked(takeRateLimit).mock.calls).toEqual([
      [chatReplyLimit, ana.email],
    ]);
  });

  it("answers 502 and files nothing when the model's line isn't valid", async () => {
    script({ say: "", done: false });

    const response = await post({ turns: [report] });

    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(BadAnswerVoiceResponse.parse(await response.json())).toEqual({
      error: "The model's answer wasn't valid",
    });
  });

  it("answers 503 and files nothing when the model doesn't answer", async () => {
    script();

    const response = await post({ turns: [report] });

    expect(response.status).toBe(503);
    expect(UnavailableVoiceResponse.parse(await response.json())).toEqual({
      error: "The model didn't answer",
    });
    expect(await listRequests()).toEqual([]);
  });

  it("answers 503 when the rate limit can't be checked, without calling the model", async () => {
    vi.mocked(takeRateLimit).mockRejectedValueOnce(down);

    const response = await post({ turns: [report] });

    expect(response.status).toBe(503);
    const body = await response.json();
    expect(UnavailableVoiceResponse.parse(body)).toEqual({
      error: "The database didn't answer",
    });
    expect(JSON.stringify(body)).not.toContain("10.0.0.5");
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("answers 503 when the request can't be saved", async () => {
    script({ say: "Thanks.", done: true }, triaged);
    vi.mocked(createRequest).mockRejectedValueOnce(down);

    const response = await post({ turns: [report] });

    expect(response.status).toBe(503);
    expect(UnavailableVoiceResponse.parse(await response.json())).toEqual({
      error: "The database didn't answer",
    });
    expect(console.error).toHaveBeenCalledWith(
      "The voice API couldn't reach the database:",
      down.message,
    );
  });
});
