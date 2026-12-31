import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { currentUser, type User } from "@/lib/auth";
import { asOwner } from "@/lib/test-database";
import { takeRateLimit, transcriptionLimit } from "@/lib/rate-limit";
import {
  BadTranscriptError,
  maxAudioBytes,
  transcribe,
  TranscriberError,
  transcriptionAvailable,
  UnreadableAudioError,
} from "@/lib/transcribe";

import { POST } from "./route";
import {
  BadAnswerTranscribeResponse,
  InvalidTranscribeResponse,
  PostTranscribeResponse,
  RejectedTranscribeResponse,
  TooManyTranscribeResponse,
  UnauthorizedTranscribeResponse,
  UnavailableTranscribeResponse,
} from "./types";

// Signed in unless a test says otherwise; src/lib/auth.test.ts tests the check.
vi.mock("@/lib/auth", () => ({ currentUser: vi.fn() }));
const ana: User = {
  email: "ana@example.com",
  name: "Ana",
  level: "agent",
};

// The transcriber is a fake a test sets; src/lib/transcribe.test.ts tests the
// conversion and the call, and src/lib/transcribe.live.test.ts the real Cohere.
vi.mock("@/lib/transcribe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transcribe")>()),
  transcribe: vi.fn(),
  transcriptionAvailable: vi.fn(),
}));

// The real limiter runs on the in-memory database; a test can make it fail.
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, takeRateLimit: vi.fn(actual.takeRateLimit) };
});

const said = "The badge printer at reception is out of labels.";

function clip(bytes: BlobPart = "sound", type = "audio/webm") {
  return new File([bytes], "clip", { type });
}

/** Posts `audio` as multipart form data, under `field`. */
function upload(
  audio: File | string,
  headers: Record<string, string> = {},
  field = "audio",
) {
  const form = new FormData();
  form.set(field, audio);
  return POST(
    new Request("http://localhost/api/transcribe", {
      method: "POST",
      headers,
      body: form,
    }),
  );
}

const down = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), {
  code: "ECONNREFUSED",
});

beforeEach(async () => {
  await asOwner("truncate rate_limits");
  vi.mocked(currentUser).mockResolvedValue(ana);
  vi.mocked(transcriptionAvailable).mockReturnValue(true);
  vi.mocked(transcribe).mockReset();
  vi.mocked(transcribe).mockResolvedValue(said);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.mocked(console.error).mockRestore();
});

describe("POST /api/transcribe", () => {
  it("answers 200 with what the clip says, passing its bytes and the request's signal", async () => {
    const response = await upload(clip("sound"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(PostTranscribeResponse.parse(await response.json())).toEqual({
      text: said,
    });
    const [bytes, signal] = vi.mocked(transcribe).mock.lastCall!;
    expect(new TextDecoder().decode(bytes)).toBe("sound");
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("answers 200 with empty text when nothing could be made out", async () => {
    vi.mocked(transcribe).mockResolvedValue("");

    const response = await upload(clip());

    expect(PostTranscribeResponse.parse(await response.json())).toEqual({
      text: "",
    });
  });

  it("answers 401 without sign-in, before reading the body", async () => {
    vi.mocked(currentUser).mockResolvedValue(null);

    const response = await upload(clip());

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    UnauthorizedTranscribeResponse.parse(await response.json());
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("answers 503 when there's no Cohere key, before reading the body", async () => {
    vi.mocked(transcriptionAvailable).mockReturnValue(false);

    const response = await upload(clip());

    expect(response.status).toBe(503);
    expect(UnavailableTranscribeResponse.parse(await response.json())).toEqual({
      error: "The transcriber isn't available",
    });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it.each([
    [
      "no audio",
      () => upload(clip(), {}, "file"),
      "Send the recording under audio.",
    ],
    ["a text field", () => upload("sound"), "Send the recording under audio."],
    ["an empty clip", () => upload(clip("")), "The recording is empty."],
    [
      "a file that isn't audio",
      () => upload(clip("sound", "application/pdf")),
      "Send an audio recording.",
    ],
    [
      "a clip over 1 MB",
      () => upload(clip(new Uint8Array(maxAudioBytes + 1))),
      "Send a recording of 1 MB or less.",
    ],
  ])("answers 400 for %s, at path audio", async (_, send, message) => {
    const response = await send();

    expect(response.status).toBe(400);
    expect(InvalidTranscribeResponse.parse(await response.json())).toEqual({
      error: "Invalid request",
      issues: [{ path: ["audio"], message }],
    });
    expect(transcribe).not.toHaveBeenCalled();
    expect(takeRateLimit).not.toHaveBeenCalled();
  });

  it("answers 400 at path audio for a clip ffmpeg can't read", async () => {
    vi.mocked(transcribe).mockRejectedValue(
      new UnreadableAudioError("That recording isn't audio.", {
        cause: new Error("Invalid data found when processing input"),
      }),
    );

    const response = await upload(clip());

    expect(response.status).toBe(400);
    expect(InvalidTranscribeResponse.parse(await response.json())).toEqual({
      error: "Invalid request",
      issues: [{ path: ["audio"], message: "That recording isn't audio." }],
    });
  });

  it("answers 413 for a form far over 1 MB, unread", async () => {
    const response = await upload(
      clip(new Uint8Array(maxAudioBytes + 100_000)),
    );

    expect(response.status).toBe(413);
    RejectedTranscribeResponse.parse(await response.json());
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("answers 403 for a form a browser sent from another site", async () => {
    const response = await upload(clip(), { "Sec-Fetch-Site": "cross-site" });

    expect(response.status).toBe(403);
    RejectedTranscribeResponse.parse(await response.json());
  });

  it("answers 429 with Retry-After past 30 clips in 10 minutes", async () => {
    for (let i = 0; i < transcriptionLimit.limit; i++) {
      expect((await upload(clip())).status).toBe(200);
    }

    const response = await upload(clip());

    expect(response.status).toBe(429);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    TooManyTranscribeResponse.parse(await response.json());
    expect(transcribe).toHaveBeenCalledTimes(transcriptionLimit.limit);
    expect(transcriptionLimit).toMatchObject({ limit: 30, windowSeconds: 600 });
  });

  it("answers 503 when the rate limit can't be read", async () => {
    vi.mocked(takeRateLimit).mockRejectedValueOnce(down);

    const response = await upload(clip());

    expect(response.status).toBe(503);
    expect(UnavailableTranscribeResponse.parse(await response.json())).toEqual({
      error: "The database didn't answer",
    });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("answers 503 when Cohere fails", async () => {
    vi.mocked(transcribe).mockRejectedValue(
      new TranscriberError("Cohere answered 500: oops"),
    );

    const response = await upload(clip());

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(UnavailableTranscribeResponse.parse(await response.json())).toEqual({
      error: "The transcriber didn't answer",
    });
  });

  it.each([
    ["ffmpeg can't start", "ffmpeg couldn't run."],
    ["the conversion runs out of time", "ffmpeg took too long."],
  ])("answers 503 when %s", async (_, message) => {
    vi.mocked(transcribe).mockRejectedValue(new TranscriberError(message));

    const response = await upload(clip());

    expect(response.status).toBe(503);
    expect(UnavailableTranscribeResponse.parse(await response.json())).toEqual({
      error: "The transcriber didn't answer",
    });
  });

  it("answers 502 when Cohere's answer isn't a transcript", async () => {
    vi.mocked(transcribe).mockRejectedValue(new BadTranscriptError("no text"));

    const response = await upload(clip());

    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    BadAnswerTranscribeResponse.parse(await response.json());
  });
});
