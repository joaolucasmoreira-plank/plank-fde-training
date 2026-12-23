import { describe, expect, it } from "vitest";

import {
  describeStep,
  type BrowseResult,
  type BrowseStep,
} from "../src/lib/browse";
import {
  browseUsage,
  formatBrowseReport,
  parseBrowseArgs,
  resultLine,
  stepLine,
  stoppedLine,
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
    model: "claude-haiku-5-5",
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
      "Done after 4 steps, 6,000 tokens in and 160 out, $0.0007 on claude-haiku-5-5.",
    );
    expect(formatBrowseReport(run("gave_up", 1))).toMatch(
      /^Gave up after 1 step, /,
    );
    expect(formatBrowseReport(run("stopped", 10))).toMatch(
      /^Stopped after 10 steps, /,
    );
  });
});

describe("the lines the terminal prints", () => {
  const hostile = "a\x1b[2Kb\x1b]0;x\x07c\u009bd\x7f";
  // Nothing below U+0020 but a line break, and nothing from U+007F to U+009F.
  const clean = (text: string) =>
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);

  const step = (over: Partial<BrowseStep>): BrowseStep => ({
    number: 1,
    action: { action: "wait", ms: 500, why: "ok" },
    model: "claude-haiku-5-5",
    inputTokens: 0,
    outputTokens: 0,
    ...over,
  });

  it("cleans a step's reason", () => {
    const line = stepLine(
      step({ action: { action: "wait", ms: 500, why: hostile } }),
    );
    clean(line);
    expect(line).toContain("\\u001b[2K");
  });

  it("cleans the address of a goto", () => {
    clean(
      stepLine(step({ action: { action: "goto", url: hostile, why: "go" } })),
    );
  });

  it("cleans a step's error", () => {
    clean(stepLine(step({ error: hostile })));
    clean(stepLine(step({ action: undefined, error: hostile })));
  });

  it("cleans the result of done and keeps its line breaks", () => {
    const line = resultLine(`${hostile}\nsecond line`);
    clean(line);
    expect(line).toContain("\nsecond line");
  });

  it("cleans the reason of give_up", () => {
    clean(resultLine(hostile));
  });

  it("cleans an error that ends the run", () => {
    clean(stoppedLine(new Error(hostile)));
    clean(stoppedLine(hostile));
  });

  it("prints ordinary text, accents and emoji as they are", () => {
    expect(resultLine("Pago em dia ✅ café 日本")).toBe(
      "Pago em dia ✅ café 日本",
    );
    expect(stoppedLine(new Error("Não deu 🙁"))).toBe(
      "The run stopped: Não deu 🙁",
    );
    expect(describeStep(step({}))).toBe(stepLine(step({})));
  });
});
