import { describe, expect, it } from "vitest";

import {
  formatCost,
  formatFrameCount,
  formatTimeline,
  parseVideoArgs,
} from "./recording";

describe("parseVideoArgs", () => {
  it("reads the file, --every and --ask", () => {
    expect(parseVideoArgs(["walk.mp4"])).toEqual({
      file: "walk.mp4",
      every: 2,
      ask: undefined,
    });
    expect(
      parseVideoArgs(["walk.mp4", "--every", "5", "--ask=What happened?"]),
    ).toEqual({ file: "walk.mp4", every: 5, ask: "What happened?" });
  });

  it.each([
    [[], /Give the recording/],
    [["a.mp4", "b.mp4"], /one recording/],
    [["a.mp4", "--every", "0"], /from 1 to 60/],
    [["a.mp4", "--every", "61"], /from 1 to 60/],
    [["a.mp4", "--every", "1.5"], /whole number/],
    [["a.mp4", "--every"], /takes a value/],
    [["a.mp4", "--ask", " "], /takes a question/],
    [["a.mp4", "--fast"], /Unknown option --fast/],
  ])("refuses %j with the usage line", (argv, reason) => {
    expect(() => parseVideoArgs(argv)).toThrow(reason);
    expect(() => parseVideoArgs(argv)).toThrow(/Usage: pnpm video/);
  });
});

describe("formatting", () => {
  it("counts the frames", () => {
    expect(formatFrameCount(5, 9.04, 2)).toBe(
      "5 frames from a 9-second recording, one every 2 s.",
    );
    expect(formatFrameCount(1, null, 2)).toBe("1 frame, one every 2 s.");
    expect(formatFrameCount(90, 600, 2)).toBe(
      "90 frames from a 600-second recording, one every 2 s. They stop at 3:00: the rest isn't read.",
    );
  });

  it("writes a line per span, with one time for a single frame", () => {
    expect(
      formatTimeline([
        { from: 0, to: 4, text: "Login page" },
        { from: 6, to: 6, text: "Dashboard" },
      ]),
    ).toBe("0:00–0:04 Login page\n0:06 Dashboard");
  });

  it("prices each call on its own", () => {
    expect(
      formatCost([
        { model: "claude-haiku-5-5", inputTokens: 60_000, outputTokens: 1_000 },
        { model: "claude-haiku-5-5", inputTokens: 60_000, outputTokens: 1_000 },
      ]),
    ).toBe("120,000 tokens in and 2,000 out, $0.0130 on claude-haiku-5-5.");
  });

  it("prices calls to 2 models each at its own price, naming both", () => {
    expect(
      formatCost([
        { model: "claude-haiku-5-5", inputTokens: 10_000, outputTokens: 0 },
        { model: "gemini-3.8-flash", inputTokens: 10_000, outputTokens: 0 },
      ]),
    ).toBe(
      "20,000 tokens in and 0 out, $0.0160 on claude-haiku-5-5 and gemini-3.8-flash.",
    );
  });
});
