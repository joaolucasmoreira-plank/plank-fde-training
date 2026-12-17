import { readFile } from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BadTranscriptError,
  transcribe,
  transcriptionAvailable,
  TranscriberError,
  UnreadableAudioError,
} from "./transcribe";

// The key a test sets; src/lib/transcribe.live.test.ts calls the real Cohere.
const settings = vi.hoisted(() => ({
  cohereApiKey: "co-test-key" as string | undefined,
}));
vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...actual,
    config: new Proxy(actual.config, {
      get: (target, key) =>
        key in settings
          ? settings[key as keyof typeof settings]
          : target[key as keyof typeof target],
    }),
  };
});

// "The badge printer at reception is out of labels.", said by macOS `say`
// and encoded as the browser records it: Opus in WebM.
const clip = new Uint8Array(
  await readFile(new URL("./fixtures/printer.webm", import.meta.url)),
);

const fetch = vi.fn<typeof globalThis.fetch>();

beforeEach(() => {
  settings.cohereApiKey = "co-test-key";
  vi.stubGlobal("fetch", fetch);
});

afterEach(() => {
  fetch.mockReset();
  vi.unstubAllGlobals();
});

describe("transcribe", () => {
  it("sends Cohere the clip as 16 kHz mono FLAC, in English, and answers the trimmed text", async () => {
    fetch.mockResolvedValueOnce(
      Response.json({ text: "  The badge printer is out of labels. " }),
    );

    const text = await transcribe(clip);

    expect(text).toBe("The badge printer is out of labels.");
    const [url, init] = fetch.mock.lastCall!;
    expect(url).toBe("https://api.cohere.com/v2/audio/transcriptions");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ Authorization: "Bearer co-test-key" });
    const form = init?.body as FormData;
    expect(form.get("model")).toBe("cohere-transcribe-2.0");
    expect(form.get("language")).toBe("en");
    const file = form.get("file") as File;
    expect(file.name).toBe("clip.flac");
    expect(file.type).toBe("audio/flac");
    const bytes = new Uint8Array(await file.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("fLaC");
    // STREAMINFO: 16,000 Hz in 20 bits, then 1 channel in the next 3.
    const rate = (bytes[18] << 12) | (bytes[19] << 4) | (bytes[20] >> 4);
    const channels = ((bytes[20] >> 1) & 0b111) + 1;
    expect(rate).toBe(16_000);
    expect(channels).toBe(1);
  });

  it("refuses bytes that aren't audio, without calling Cohere", async () => {
    await expect(
      transcribe(new TextEncoder().encode("not a recording")),
    ).rejects.toBeInstanceOf(UnreadableAudioError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["an HLS playlist", "#EXTM3U\n#EXTINF:1,\nfile:///etc/hosts\n"],
    ["an ffconcat list", "ffconcat version 1.0\nfile /etc/hosts\n"],
  ])(
    "refuses %s, which would open other files, without calling Cohere",
    async (_, list) => {
      await expect(
        transcribe(new TextEncoder().encode(list)),
      ).rejects.toBeInstanceOf(UnreadableAudioError);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("fails with a TranscriberError, naming the status, when Cohere answers an error", async () => {
    fetch.mockResolvedValueOnce(
      Response.json({ message: "rate limited" }, { status: 429 }),
    );

    const failure = transcribe(clip);

    await expect(failure).rejects.toBeInstanceOf(TranscriberError);
    await expect(failure).rejects.toThrow(/429.*rate limited/);
  });

  it("fails with a TranscriberError when Cohere can't be reached", async () => {
    fetch.mockRejectedValueOnce(new TypeError("fetch failed"));

    await expect(transcribe(clip)).rejects.toBeInstanceOf(TranscriberError);
  });

  it.each([
    ["no text", Response.json({ id: "x" })],
    ["text that isn't a string", Response.json({ text: 4 })],
    ["a body that isn't JSON", new Response("<html>")],
  ])("fails with a BadTranscriptError on %s", async (_, answer) => {
    fetch.mockResolvedValueOnce(answer);

    await expect(transcribe(clip)).rejects.toBeInstanceOf(BadTranscriptError);
  });

  it("is available only with a key, and fails without one, calling nothing", async () => {
    expect(transcriptionAvailable()).toBe(true);
    settings.cohereApiKey = undefined;

    expect(transcriptionAvailable()).toBe(false);
    await expect(transcribe(clip)).rejects.toBeInstanceOf(TranscriberError);
    expect(fetch).not.toHaveBeenCalled();
  });
});
