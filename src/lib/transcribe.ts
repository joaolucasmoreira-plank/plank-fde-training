// Turns what the voice line recorded into text with Cohere Transcribe. The
// browser records webm, mp4 or ogg, which Cohere doesn't take, so the
// ffmpeg that ships with the app converts each clip to 16 kHz mono FLAC
// first.

import "server-only";

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

import { config } from "@/lib/config";
import { runFfmpeg } from "@/lib/video";

/** The largest clip, in bytes: 30 seconds at the voice line's 32 kbps is about 120 KB. */
export const maxAudioBytes = 1024 * 1024;

/** The most seconds of a clip that are read; the voice line ends a clip at 30. */
export const maxClipSeconds = 30;

export const transcriptionModel = "cohere-transcribe-2.0";

const endpoint = "https://api.cohere.com/v2/audio/transcriptions";

/** How long Cohere may take, in milliseconds. */
const timeoutMs = 20_000;

/** How long ffmpeg may take to convert a clip, in milliseconds. */
const conversionMs = 15_000;

/** Whether a Cohere key is set, so the voice line can listen. */
export function transcriptionAvailable(): boolean {
  return config.cohereApiKey !== undefined;
}

/**
 * ffmpeg couldn't read the clip as audio, as opposed to not running at all or
 * running out of time, which are `TranscriberError`s.
 */
export class UnreadableAudioError extends Error {}

/** Cohere answered, but not with a transcript. */
export class BadTranscriptError extends Error {}

/** Cohere didn't answer, or answered with an error. */
export class TranscriberError extends Error {}

const CohereTranscript = z.object({ text: z.string() });

/** The clip as 16 kHz mono FLAC, at most `maxClipSeconds` long. */
async function toFlac(
  audio: Uint8Array,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const dir = await mkdtemp(path.join(tmpdir(), "transcribe-"));
  try {
    const input = path.join(dir, "clip");
    const output = path.join(dir, "clip.flac");
    await writeFile(input, audio);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), conversionMs);
    try {
      await runFfmpeg(
        [
          "-v",
          "error",
          "-nostdin",
          // The clip is untrusted: read only the containers browsers record in
          // (WebM, Ogg, MP4), never a playlist that opens other files or URLs.
          "-protocol_whitelist",
          "file",
          "-format_whitelist",
          "matroska,ogg,mov",
          "-i",
          input,
          "-t",
          String(maxClipSeconds),
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          output,
        ],
        signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal,
      );
    } catch (error) {
      if (signal?.aborted || deadline.signal.aborted) {
        throw new TranscriberError(
          signal?.aborted
            ? "The conversion was stopped."
            : "ffmpeg took too long.",
          { cause: error },
        );
      }
      // runFfmpeg's own message, or the system's error, which has a code,
      // when ffmpeg can't start; ffmpeg's last line when it can't read the clip.
      const cannotStart =
        error instanceof Error &&
        (error.message.startsWith("ffmpeg isn't installed") || "code" in error);
      if (cannotStart) {
        throw new TranscriberError("ffmpeg couldn't run.", { cause: error });
      }
      throw new UnreadableAudioError("That recording isn't audio.", {
        cause: error,
      });
    } finally {
      clearTimeout(timer);
    }
    return new Uint8Array(await readFile(output));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * What the caller said in `audio`, in English, trimmed; empty when they said
 * nothing Cohere could make out.
 */
export async function transcribe(
  audio: Uint8Array,
  signal?: AbortSignal,
): Promise<string> {
  const apiKey = config.cohereApiKey;
  if (apiKey === undefined)
    throw new TranscriberError("COHERE_API_KEY isn't set.");

  const form = new FormData();
  form.append("model", transcriptionModel);
  form.append("language", "en");
  form.append(
    "file",
    new Blob([(await toFlac(audio, signal)) as Uint8Array<ArrayBuffer>], {
      type: "audio/flac",
    }),
    "clip.flac",
  );

  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    throw new TranscriberError("Cohere didn't answer.", { cause: error });
  }
  if (!response.ok) {
    // Cohere's error message says what it refused, never the key.
    const reason = (await response.text().catch(() => "")).slice(0, 200);
    throw new TranscriberError(`Cohere answered ${response.status}: ${reason}`);
  }

  const body: unknown = await response.json().catch(() => undefined);
  const parsed = CohereTranscript.safeParse(body);
  if (!parsed.success) {
    throw new BadTranscriptError("Cohere's answer had no transcript.");
  }
  return parsed.data.text.trim();
}
