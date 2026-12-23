import { execFileSync } from "node:child_process";
import { mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  askRecording,
  clock,
  describeFrames,
  duration,
  ffmpeg,
  extractFrames,
  readUpTo,
  runFfmpeg,
  splitPngs,
  summarize,
  type Frame,
  type Scene,
} from "./video";
import type { Usage } from "./models";

// The frame tests run the ffmpeg that ships with the app, as CI does.
let dir = "";

/** A test pattern ffmpeg generates: `seconds` long, `width` pixels wide. */
function pattern(name: string, seconds: number, width: number): string {
  const file = path.join(dir, name);
  execFileSync(ffmpeg, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `testsrc=duration=${seconds}:size=${width}x${(width * 9) / 16}:rate=10`,
    "-pix_fmt",
    "yuv420p",
    file,
  ]);
  return file;
}

/** A PNG's width, from its header. */
const widthOf = (png: Buffer) => png.readUInt32BE(16);

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "video-"));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("extractFrames", () => {
  it("takes a frame every 2 seconds from a 5-second recording, the first at 0", async () => {
    const file = pattern("five.mp4", 5, 640);

    const frames = await extractFrames(file, { every: 2 });

    expect(frames.map((frame) => frame.at)).toEqual([0, 2, 4]);
    for (const frame of frames) {
      expect(frame.png.subarray(1, 4).toString()).toBe("PNG");
    }
    expect(await duration(file)).toBe(5);
  });

  it("gives the last frame's time when the container doesn't say the length", async () => {
    // A WebM written as it streams, like a browser recording, has no length.
    const file = path.join(dir, "live.webm");
    execFileSync(
      ffmpeg,
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=1:size=320x180:rate=10",
        "-c:v",
        "libvpx",
        "-f",
        "webm",
        "-live",
        "1",
        "pipe:1",
      ],
      { stdio: ["ignore", openSync(file, "w"), "inherit"] },
    );

    // The last frame starts at 0.9 s and ends at 1 s; ffmpeg builds differ
    // on which they report.
    const length = await duration(file);
    expect(length).toBeGreaterThanOrEqual(0.9);
    expect(length).toBeLessThanOrEqual(1);
  });

  it("scales a 1,600-pixel-wide recording to 1,024 and leaves a narrow one as it is", async () => {
    const [wide] = await extractFrames(pattern("wide.mp4", 1, 1600));
    const [narrow] = await extractFrames(pattern("narrow.mp4", 1, 320));

    expect(widthOf(wide.png)).toBe(1024);
    expect(widthOf(narrow.png)).toBe(320);
  });

  it("takes the picture shown at each frame's time", async () => {
    // A 10-frame-a-second pattern changes every tenth of a second, so a
    // frame from 0.9 s instead of 0 s doesn't match.
    const file = pattern("timed.mp4", 5, 320);

    const frames = await extractFrames(file, { every: 2 });

    for (const frame of frames) {
      const shown = execFileSync(ffmpeg, [
        "-v",
        "error",
        "-i",
        file,
        "-ss",
        String(frame.at),
        "-frames:v",
        "1",
        "-f",
        "image2pipe",
        "-c:v",
        "png",
        "pipe:1",
      ]);
      expect(frame.png.equals(shown), `frame at ${frame.at} s`).toBe(true);
    }
  });

  it("stops at the frame limit", async () => {
    const frames = await extractFrames(pattern("limit.mp4", 5, 320), {
      every: 1,
      limit: 2,
    });

    expect(frames.map((frame) => frame.at)).toEqual([0, 1]);
  });

  it("throws for a missing file, and ffmpeg's error for one that isn't a video", async () => {
    await expect(extractFrames(path.join(dir, "missing.mp4"))).rejects.toThrow(
      /isn't a file/,
    );
    await expect(extractFrames(import.meta.filename)).rejects.toThrow(
      /Invalid data/,
    );
  });

  it("refuses a playlist that names another file on this machine", async () => {
    // An HLS playlist whose segment is a video elsewhere on disk: without
    // the format whitelist, ffmpeg reads that file and shows it in frames.
    const video = pattern("named.ts", 2, 320);
    const playlist = path.join(dir, "upload");
    writeFileSync(
      playlist,
      `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\n${video}\n#EXT-X-ENDLIST\n`,
    );

    await expect(extractFrames(playlist)).rejects.toThrow();
    await expect(duration(playlist)).rejects.toThrow();
  });
});

describe("runFfmpeg", () => {
  // A test pattern with no end: ffmpeg runs until it's killed.
  const endless = "-v error -f lavfi -i testsrc -f null -".split(" ");
  const reason = new DOMException("Too long", "TimeoutError");

  it("kills ffmpeg when the signal fires, and throws its reason", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(reason), 200);

    // It settles only once ffmpeg has exited, which it never does by itself.
    await expect(runFfmpeg(endless, stop.signal)).rejects.toBe(reason);
  });

  it("throws the reason of a signal that has already fired", async () => {
    await expect(runFfmpeg(endless, AbortSignal.abort(reason))).rejects.toBe(
      reason,
    );
  });
});

describe("splitPngs", () => {
  it("throws on bytes that aren't a whole PNG", () => {
    expect(() => splitPngs(Buffer.from("not a png"))).toThrow(/isn't a PNG/);
    const signatureOnly = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
    expect(() => splitPngs(signatureOnly)).toThrow(/middle of a PNG/);
  });
});

describe("readUpTo", () => {
  it("gives where reading stopped only when the recording gave the most frames", () => {
    const at = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ at: i * 2, text: "Screen" }));

    expect(readUpTo(at(89))).toBeNull();
    expect(readUpTo(at(90))).toBe(180);
  });
});

describe("clock", () => {
  it.each([
    [0, "0:00"],
    [4, "0:04"],
    [75, "1:15"],
  ])("writes %i seconds as %s", (seconds, text) => {
    expect(clock(seconds)).toBe(text);
  });
});

type Call = MockLanguageModelV4["doGenerateCalls"][number];

/** A model that answers each call with the next of `answers`, as JSON or text. */
function scripted(answers: unknown[]) {
  let next = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const answer = answers[next++];
      return {
        content: [
          {
            type: "text",
            text: typeof answer === "string" ? answer : JSON.stringify(answer),
          },
        ],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: {
            total: 100,
            noCache: 100,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 10, text: 10, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}

/**
 * A model whose calls after the first `answered` never answer: like a real
 * request, each ends only when its signal fires. `onSilence` runs at each.
 */
function silentAfter(answered: unknown[], onSilence: () => void) {
  const answering = scripted(answered);
  let calls = 0;
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      if (calls++ < answered.length) return answering.doGenerate(options);
      return new Promise((_, reject) => {
        const { abortSignal } = options;
        abortSignal?.addEventListener("abort", () =>
          reject(abortSignal.reason),
        );
        onSilence();
      });
    },
  });
}

/** The parts of the user's message in one call, as `text:…` or `file`. */
function partsOf(call: Call): string[] {
  return call.prompt.flatMap((message) =>
    message.role === "user" && typeof message.content !== "string"
      ? message.content.map((part) =>
          part.type === "text" ? `text:${part.text}` : part.type,
        )
      : [],
  );
}

/**
 * A model whose calls end when the test says: `answer(n)` or `fail(n, error)`
 * ends the nth call started, and `started(n)` waits for n calls to have
 * started. A call also ends, rejecting, when its signal fires.
 */
function controlled() {
  const ends: ((end: () => unknown) => void)[] = [];
  let watching: { count: number; resume: () => void } | undefined;
  const model = new MockLanguageModelV4({
    doGenerate: (options) =>
      new Promise((resolve, reject) => {
        ends.push((end) => {
          try {
            resolve(end() as never);
          } catch (error) {
            reject(error);
          }
        });
        options.abortSignal?.addEventListener("abort", () =>
          reject(options.abortSignal?.reason),
        );
        if (watching && ends.length >= watching.count) watching.resume();
      }),
  });
  const response = (at: number) => ({
    content: [{ type: "text" as const, text: JSON.stringify(notesFor([at])) }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage: {
      inputTokens: {
        total: 100,
        noCache: 100,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: 10, text: 10, reasoning: undefined },
    },
    warnings: [],
  });
  return {
    model,
    calls: () => ends.length,
    started: (count: number) =>
      new Promise<void>((resolve) => {
        if (ends.length >= count) resolve();
        else watching = { count, resume: resolve };
      }),
    answer: (n: number) => ends[n](() => response(frames[n].at)),
    fail: (n: number, error: Error) =>
      ends[n](() => {
        throw error;
      }),
  };
}

const frames: Frame[] = [0, 2, 4, 6, 8, 10, 12].map((at) => ({
  at,
  png: Buffer.from(`frame ${at}`),
}));

const notesFor = (times: number[]) => ({
  notes: times.map((at) => ({ at, text: `Screen at ${at}` })),
});

describe("describeFrames", () => {
  it("sends 3 frames a call, each after its time, and gives a note per frame", async () => {
    const model = scripted([
      notesFor([0, 2, 4]),
      notesFor([6, 8, 10]),
      notesFor([12]),
    ]);

    const spent: Usage[] = [];
    const scenes = await describeFrames(frames, model, spent, { batch: 3 });

    expect(model.doGenerateCalls).toHaveLength(3);
    expect(partsOf(model.doGenerateCalls[0])).toEqual([
      "text:Frame at 0:00 (0 seconds):",
      "file",
      "text:Frame at 0:02 (2 seconds):",
      "file",
      "text:Frame at 0:04 (4 seconds):",
      "file",
    ]);
    expect(scenes).toEqual(notesFor([0, 2, 4, 6, 8, 10, 12]).notes);
    expect(spent).toEqual(
      Array(3).fill({
        model: "mock-model-id",
        inputTokens: 100,
        outputTokens: 10,
      }),
    );
  });

  it("counts a call whose answer isn't the notes asked for", async () => {
    const spent: Usage[] = [];

    await expect(
      describeFrames(frames.slice(0, 1), scripted(["not JSON"]), spent),
    ).rejects.toThrow();
    expect(spent).toEqual([
      { model: "mock-model-id", inputTokens: 100, outputTokens: 10 },
    ]);
  });

  it("makes 3 calls at a time, keeping the notes in order", async () => {
    let inFlight = 0;
    let most = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight--;
        const at = Number(
          /\((\d+) seconds\)/.exec(partsOf(options).join(""))?.[1],
        );
        return {
          content: [{ type: "text", text: JSON.stringify(notesFor([at])) }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: {
              total: 1,
              noCache: 1,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
          warnings: [],
        };
      },
    });

    const scenes = await describeFrames(frames, model, [], { batch: 1 });

    expect(most).toBe(3);
    expect(scenes).toEqual(notesFor([0, 2, 4, 6, 8, 10, 12]).notes);
  });

  it("stops a model that never answers when the signal fires, counting the calls that did", async () => {
    const stop = new AbortController();
    // The first wave of 3 answers, the second goes silent, and the 7th
    // frame's call never starts.
    const model = silentAfter(
      [notesFor([0]), notesFor([2]), notesFor([4])],
      () => setTimeout(() => stop.abort(), 10),
    );
    const spent: Usage[] = [];

    await expect(
      describeFrames(frames, model, spent, { batch: 1, signal: stop.signal }),
    ).rejects.toThrow();

    expect(model.doGenerateCalls).toHaveLength(6);
    expect(spent).toHaveLength(3);
  });

  it("waits for every running call after one fails, counting what they spent", async () => {
    const gate = controlled();
    const spent: Usage[] = [];

    const outcome = describeFrames(frames, gate.model, spent, {
      batch: 1,
    }).then(
      () => "answered",
      (error: Error) => error.message,
    );
    await gate.started(3);
    gate.fail(0, new Error("first broke"));
    gate.answer(2);
    let ended = false;
    void outcome.then(() => (ended = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toBe(false);
    gate.answer(1);

    expect(await outcome).toBe("first broke");
    expect(spent).toHaveLength(2);
    expect(gate.calls()).toBe(3);
  });

  it("throws the error of the first call to fail", async () => {
    const gate = controlled();

    const outcome = describeFrames(frames, gate.model, [], {
      batch: 1,
    }).catch((error: Error) => error.message);
    await gate.started(3);
    gate.fail(2, new Error("third broke first"));
    gate.fail(0, new Error("first broke later"));
    gate.fail(1, new Error("second broke last"));

    expect(await outcome).toBe("third broke first");
  });

  it("starts the next call as soon as one finishes, never more than 3 at once", async () => {
    const gate = controlled();

    const result = describeFrames(frames.slice(0, 4), gate.model, [], {
      batch: 1,
    });
    await gate.started(3);
    await new Promise((resolve) => setImmediate(resolve));
    expect(gate.calls()).toBe(3);
    gate.answer(1);
    await gate.started(4);
    gate.answer(0);
    gate.answer(2);
    gate.answer(3);

    expect((await result).map((scene) => scene.at)).toEqual([0, 2, 4, 6]);
  });

  it("keeps the notes in the order of the frames, whatever order the calls end in", async () => {
    const gate = controlled();

    const result = describeFrames(frames.slice(0, 3), gate.model, [], {
      batch: 1,
    });
    await gate.started(3);
    gate.answer(2);
    gate.answer(0);
    gate.answer(1);

    expect((await result).map((scene) => scene.at)).toEqual([0, 2, 4]);
  });

  it("works with no frames, with fewer than 3 calls and with exactly 3", async () => {
    expect(await describeFrames([], scripted([]), [])).toEqual([]);
    for (const count of [2, 3]) {
      const answers = frames.slice(0, count).map((f) => notesFor([f.at]));
      const scenes = await describeFrames(
        frames.slice(0, count),
        scripted(answers),
        [],
        { batch: 1 },
      );
      expect(scenes).toHaveLength(count);
    }
  });

  it("starts no call after one fails", async () => {
    const gate = controlled();

    const outcome = describeFrames(frames, gate.model, [], {
      batch: 1,
    }).catch((error: Error) => error.message);
    await gate.started(3);
    gate.fail(0, new Error("broke"));
    gate.answer(1);
    gate.answer(2);

    expect(await outcome).toBe("broke");
    expect(gate.calls()).toBe(3);
  });

  it("throws the signal's reason, starting nothing more, unless a call had already failed", async () => {
    const stop = new AbortController();
    const gate = controlled();
    const outcome = describeFrames(frames, gate.model, [], {
      batch: 1,
      signal: stop.signal,
    }).catch((error: unknown) => error);
    await gate.started(3);
    const reason = new Error("stopped by caller");
    stop.abort(reason);

    expect(await outcome).toBe(reason);
    expect(gate.calls()).toBe(3);

    const again = new AbortController();
    const second = controlled();
    const failed = describeFrames(frames, second.model, [], {
      batch: 1,
      signal: again.signal,
    }).catch((error: Error) => error.message);
    await second.started(3);
    second.fail(1, new Error("failed before"));
    again.abort(new Error("then stopped"));

    expect(await failed).toBe("failed before");
  });

  it("sends 8 frames a call by default", async () => {
    const model = scripted([notesFor([0, 2, 4, 6, 8, 10, 12])]);

    await describeFrames(frames, model, []);

    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it.each([
    ["a note missing", [0, 2]],
    ["a note at another time", [0, 2, 5]],
  ])("throws on %s, still counting the call", async (_, times) => {
    const model = scripted([notesFor(times)]);
    const spent: Usage[] = [];

    await expect(
      describeFrames(frames.slice(0, 3), model, spent, { batch: 3 }),
    ).rejects.toThrow(/notes at/);
    expect(spent).toHaveLength(1);
  });
});

const scenes: Scene[] = [
  { at: 0, text: "Login page" },
  { at: 2, text: "Login page, email typed" },
  { at: 4, text: "Login page, password typed" },
  { at: 6, text: "Dashboard reading Welcome back" },
];

describe("summarize", () => {
  it("gives the model's spans as the timeline", async () => {
    const spans = [
      { from: 0, to: 4, text: "Login page" },
      { from: 6, to: 6, text: "Dashboard: Welcome back" },
    ];
    const model = scripted([{ spans }]);

    const timeline = await summarize(scenes, model, []);

    expect(timeline).toEqual(spans);
  });

  it("stops a model that never answers when the signal fires", async () => {
    const stop = new AbortController();
    const model = silentAfter([], () => stop.abort());

    await expect(
      summarize(scenes, model, [], { signal: stop.signal }),
    ).rejects.toThrow();

    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it.each([
    [
      "a gap",
      [
        { from: 0, to: 2 },
        { from: 6, to: 6 },
      ],
    ],
    ["a time that isn't a frame's", [{ from: 0, to: 3 }]],
    ["frames left out", [{ from: 0, to: 4 }]],
    [
      "spans out of order",
      [
        { from: 4, to: 6 },
        { from: 0, to: 2 },
      ],
    ],
  ])("throws on %s, still counting the call", async (_, spans) => {
    const model = scripted([
      { spans: spans.map((span) => ({ ...span, text: "Screen" })) },
    ]);
    const spent: Usage[] = [];

    await expect(summarize(scenes, model, spent)).rejects.toThrow(/timeline/);
    expect(spent).toHaveLength(1);
  });
});

describe("askRecording", () => {
  it("answers from the notes in one text call, with no frames", async () => {
    const model = scripted(["The dashboard said Welcome back, at 0:06."]);

    const answer = await askRecording(
      scenes,
      "What did the dashboard say?",
      model,
      [],
    );

    expect(answer).toBe("The dashboard said Welcome back, at 0:06.");
    expect(model.doGenerateCalls).toHaveLength(1);
    const parts = partsOf(model.doGenerateCalls[0]);
    expect(parts).not.toContain("file");
    expect(parts.join("")).toContain(
      "[0:06, 6 s] Dashboard reading Welcome back",
    );
  });

  it("tells the model where the notes stop when the recording gave the most frames", async () => {
    const long = Array.from({ length: 90 }, (_, i) => ({
      at: i * 2,
      text: "Spreadsheet",
    }));
    const model = scripted(["The notes don't reach 4:00."]);

    const short = scripted(["No."]);

    await askRecording(long, "What happens at 4:00?", model, []);
    await askRecording(scenes, "Anything?", short, []);

    expect(partsOf(model.doGenerateCalls[0]).join("")).toContain(
      "The notes stop at 3:00",
    );
    expect(partsOf(short.doGenerateCalls[0]).join("")).not.toContain(
      "The notes stop",
    );
  });

  it("says where reading stopped at the interval that was used", async () => {
    const hour = Array.from({ length: 90 }, (_, i) => ({
      at: i * 60,
      text: "Spreadsheet",
    }));
    const model = scripted(["No."]);

    await askRecording(hour, "Anything?", model, [], 60);

    expect(partsOf(model.doGenerateCalls[0]).join("")).toContain(
      "The notes stop at 90:00",
    );
  });

  it("throws on an empty answer", async () => {
    await expect(
      askRecording(scenes, "Anything?", scripted(["  "]), []),
    ).rejects.toThrow(/empty answer/);
  });
});
