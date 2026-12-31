import type { User } from "@/lib/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { chatReplyLimit, takeRateLimit } from "@/lib/rate-limit";
import { saveRecording } from "@/lib/recordings";
import { askRecording } from "@/lib/video";

import { askAboutRecording } from "./actions";
import { createRequest } from "./store";

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  track: vi.fn(async () => {}),
}));
const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ana@example.com",
    name: "Ana",
    level: "agent",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/routing", () => ({
  modelFor: vi.fn((task: string) => ({ modelId: task })),
}));
vi.mock("@/lib/video", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video")>()),
  askRecording: vi.fn(),
}));
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, takeRateLimit: vi.fn(actual.takeRateLimit) };
});

function form(question: string) {
  const data = new FormData();
  data.set("question", question);
  return data;
}

async function recordingId() {
  const request = await createRequest({ title: "Refund", details: "Details" });
  const saved = await saveRecording(request.id, {
    name: "walk.mp4",
    seconds: 3,
    scenes: [{ at: 0, text: "Login page" }],
    summary: [{ from: 0, to: 0, text: "Login page" }],
  });
  return saved.id;
}

/** Chat replies Ana has used in the current window. */
async function used() {
  const rows = await query<{ count: number }>(
    "select count from rate_limits where key = 'chat:ana@example.com'",
  );
  return rows[0]?.count ?? 0;
}

beforeEach(async () => {
  await asOwner("truncate requests cascade");
  await asOwner("truncate rate_limits");
  vi.mocked(takeRateLimit).mockClear();
  vi.mocked(askRecording).mockReset();
  requireUser.mockClear();
});

describe("askAboutRecording limit", () => {
  it("refuses with how long to wait, and calls no model, once the limit is used up", async () => {
    const id = await recordingId();
    for (let i = 0; i < chatReplyLimit.limit; i++) {
      await takeRateLimit(chatReplyLimit, "ana@example.com");
    }

    const state = await askAboutRecording(id, {}, form("When?"));

    expect(state.error).toMatch(
      /^You've asked too many questions\. Try again in .+\.$/,
    );
    expect(state.answer).toBeUndefined();
    expect(askRecording).not.toHaveBeenCalled();
  });

  it("counts an answered question as one chat reply", async () => {
    const id = await recordingId();
    vi.mocked(askRecording).mockResolvedValueOnce("At 0:00.");

    expect(await askAboutRecording(id, {}, form("When?"))).toEqual({
      question: "When?",
      answer: "At 0:00.",
    });
    expect(await used()).toBe(1);
  });

  it("doesn't count an empty question or one about a missing recording", async () => {
    const id = await recordingId();

    await askAboutRecording(id, {}, form("  "));
    expect(
      await askAboutRecording(crypto.randomUUID(), {}, form("When?")),
    ).toEqual({ error: "This recording no longer exists." });

    expect(await used()).toBe(0);
    expect(askRecording).not.toHaveBeenCalled();
  });

  it("turns a signed-out person away before anything is counted", async () => {
    const id = await recordingId();
    requireUser.mockImplementationOnce(async (path) => {
      throw new Error(`NEXT_REDIRECT /sign-in?next=${path}`);
    });

    await expect(askAboutRecording(id, {}, form("When?"))).rejects.toThrow(
      "NEXT_REDIRECT",
    );
    expect(takeRateLimit).not.toHaveBeenCalled();
    expect(askRecording).not.toHaveBeenCalled();
  });
});
