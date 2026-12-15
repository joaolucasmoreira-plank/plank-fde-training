import { describe, expect, it } from "vitest";

import type { BrowseResult } from "../src/lib/browse";
import {
  browseModel,
  browseUsage,
  formatBrowseReport,
  parseBrowseArgs,
} from "./browsing";

const task = "Find the payment status of invoice INV-4411.";

describe("parseBrowseArgs", () => {
  it("reads the start, the task and 10 steps by default", () => {
    expect(
      parseBrowseArgs(["--start", "https://portal.example.com", task]),
    ).toEqual({
      start: "https://portal.example.com/",
      task,
      steps: 10,
    });
  });

  it("takes --steps and --start= in any order", () => {
    expect(
      parseBrowseArgs([
        task,
        "--steps",
        "4",
        "--start=http://localhost:3000/x",
      ]),
    ).toEqual({ start: "http://localhost:3000/x", task, steps: 4 });
    expect(
      parseBrowseArgs(["--steps=20", "--start", "https://a.test", task]).steps,
    ).toBe(20);
  });

  it("gives a file: start as the path to serve", () => {
    expect(
      parseBrowseArgs([
        "--start",
        "file:///Users/me/portal/legacy-portal.html",
        task,
      ]),
    ).toEqual({
      start: "file:///Users/me/portal/legacy-portal.html",
      file: "/Users/me/portal/legacy-portal.html",
      task,
      steps: 10,
    });
  });

  it.each([
    [[task], "Give the address to start at with --start."],
    [["--start", "https://a.test"], "Give the task."],
    [["--start", "https://a.test", "  "], "Give the task."],
    [["--start"], "--start takes a value."],
    [["--start", "--steps", "3", task], "--start takes a value."],
    [["--start", "nowhere", task], "nowhere isn't an address."],
    [
      ["--start", "ftp://a.test", task],
      "--start must be an http, https or file address.",
    ],
    [
      ["--start", "https://a.test", "--steps", "0", task],
      "--steps must be from 1 to 20.",
    ],
    [
      ["--start", "https://a.test", "--steps", "21", task],
      "--steps must be from 1 to 20.",
    ],
    [
      ["--start", "https://a.test", "--steps", "2.5", task],
      "--steps takes a whole number.",
    ],
    [["--start", "https://a.test", "--fast", task], "Unknown option --fast."],
    [
      ["--start", "https://a.test", "find", "it"],
      "Give the task as one quoted argument.",
    ],
  ])("refuses %o", (argv, message) => {
    expect(() => parseBrowseArgs(argv)).toThrow(`${message}\n${browseUsage}`);
  });
});

describe("formatBrowseReport", () => {
  const step = (inputTokens: number, outputTokens: number) => ({
    number: 1,
    action: undefined,
    inputTokens,
    outputTokens,
  });

  const run = (outcome: BrowseResult["outcome"], steps = 4): BrowseResult => ({
    outcome,
    result: "x",
    steps: Array.from({ length: steps }, () => step(1_500, 40)),
    inputTokens: 1_500 * steps,
    outputTokens: 40 * steps,
    calls: steps,
  });

  it("says how the run ended, its tokens and its dollars", () => {
    // 6,000 in at $0.1/M and 160 out at $0.5/M.
    expect(formatBrowseReport(run("done"))).toBe(
      `Done after 4 steps, 6,000 tokens in and 160 out, $0.0007 on ${browseModel}.`,
    );
    expect(formatBrowseReport(run("gave_up", 1))).toMatch(
      /^Gave up after 1 step, /,
    );
    expect(formatBrowseReport(run("stopped", 10))).toMatch(
      /^Stopped after 10 steps, /,
    );
  });
});
