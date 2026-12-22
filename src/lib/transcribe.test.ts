import { access, readFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BadTranscriptError,
  transcribe,
  transcriptionAvailable,
  TranscriberError,
  UnreadableAudioError,
} from "./transcribe";

// Real ffmpeg unless a test sets `ffmpegRun`.
const video = vi.hoisted(() => ({
  ffmpegRun: undefined as
    undefined | ((args: string[], signal?: AbortSignal) => Promise<never>),
}));
vi.mock("@/lib/video", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video")>();
  return {
    ...actual,
    runFfmpeg: (args: string[], signal?: AbortSignal) =>
      video.ffmpegRun
        ? video.ffmpegRun(args, signal)
        : actual.runFfmpeg(args, signal),
  };
});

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
  video.ffmpegRun = undefined;
  settings.cohereApiKey = "co-test-key";
  vi.stubGlobal("fetch", fetch);
});

afterEach(() => {
  vi.useRealTimers();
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

  describe("when ffmpeg can't convert the clip", () => {
    /** The folder the conversion made, from the input path it gave ffmpeg. */
    let folder = "";
    beforeEach(() => {
      folder = "";
    });
    /** Until ffmpeg has been started; real time, so fake timers can't stall it. */
    const started = async () => {
      while (folder === "") await new Promise((done) => setImmediate(done));
    };
    const exists = (file: string) =>
      access(file).then(
        () => true,
        () => false,
      );
    const run =
      (fail: (signal?: AbortSignal) => Promise<never>) =>
      (args: string[], signal?: AbortSignal) => {
        folder = path.dirname(args[args.indexOf("-i") + 1]);
        return fail(signal);
      };
    const untilAborted = (signal?: AbortSignal) =>
      new Promise<never>((_, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason)),
      );

    it.each([
      [
        "isn't installed",
        new Error("ffmpeg isn't installed. Run pnpm install."),
      ],
      [
        "can't be run",
        Object.assign(new Error("spawn EACCES"), { code: "EACCES" }),
      ],
    ])(
      "fails with a TranscriberError, not UnreadableAudioError, when ffmpeg %s",
      async (_, error) => {
        video.ffmpegRun = run(() => Promise.reject(error));

        const failure = transcribe(clip);

        await expect(failure).rejects.toBeInstanceOf(TranscriberError);
        await expect(failure).rejects.not.toBeInstanceOf(UnreadableAudioError);
        expect(await exists(folder)).toBe(false);
        expect(fetch).not.toHaveBeenCalled();
      },
    );

    it("keeps UnreadableAudioError for ffmpeg's own complaint, and removes the folder", async () => {
      video.ffmpegRun = run(() =>
        Promise.reject(new Error("Invalid data found when processing input")),
      );

      await expect(transcribe(clip)).rejects.toBeInstanceOf(
        UnreadableAudioError,
      );
      expect(await exists(folder)).toBe(false);
    });

    it("kills ffmpeg when the request's signal aborts, and removes the folder", async () => {
      video.ffmpegRun = run(untilAborted);
      const controller = new AbortController();

      const failure = transcribe(clip, controller.signal);
      await started();
      controller.abort(new Error("The caller left."));

      await expect(failure).rejects.toBeInstanceOf(TranscriberError);
      expect(await exists(folder)).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
    });

    it("kills ffmpeg at its time limit with a TranscriberError, and removes the folder", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      video.ffmpegRun = run(untilAborted);

      const failure = transcribe(clip);
      const settled = expect(failure).rejects.toBeInstanceOf(TranscriberError);
      await started();
      await vi.advanceTimersByTimeAsync(15_000);

      await settled;
      expect(await exists(folder)).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
    });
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
